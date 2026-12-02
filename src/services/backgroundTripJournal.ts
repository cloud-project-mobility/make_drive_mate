import {
  addGpsPoint,
  createGpsAccumulator,
  GPS_MAX_GAP_MS,
  type GpsAccumulator,
  type GpsPoint,
} from '../domain/gps';
import { isActiveTrip } from '../domain/state';
import type { ActiveTrip } from '../domain/types';
import { GARAGE_KEY, readLocalSnapshot } from './deviceGarage';

export const BACKGROUND_TRIP_KEY = '@drivemate/background-trip:v1';
const MAX_SECONDS = 604_800;
const archivedKey = (scope: string | null) =>
  `${BACKGROUND_TRIP_KEY}:garage:${encodeURIComponent(scope ?? 'local')}`;
export interface BackgroundTripRecord {
  version: 1;
  scope: string | null;
  trip: ActiveTrip;
  phase: 'recording' | 'paused' | 'cancelled';
  accumulator: GpsAccumulator;
  segmentStartedAt: number;
  segmentSeconds: number;
  watermark: number;
}
export interface JournalStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}
export interface TripBinding {
  scope: string | null;
  tripId: string;
}
const finite = (value: unknown, maximum: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum;

export function parseBackgroundTrip(raw: string): BackgroundTripRecord {
  if (raw.length > 32_768) throw new Error('백그라운드 주행 기록을 확인해 주세요.');
  const value = JSON.parse(raw) as BackgroundTripRecord;
  if (
    !value ||
    value.version !== 1 ||
    !isActiveTrip(value.trip) ||
    !(value.scope === null || (typeof value.scope === 'string' && value.scope.length <= 4000)) ||
    !['recording', 'paused', 'cancelled'].includes(value.phase) ||
    !finite(value.segmentStartedAt, 8.64e15) ||
    !finite(value.watermark, 8.64e15) ||
    !finite(value.segmentSeconds, MAX_SECONDS) ||
    !value.accumulator ||
    !finite(value.accumulator.distanceMeters, 2_000_000_000) ||
    !finite(value.accumulator.acceptedPoints, 1e9) ||
    !finite(value.accumulator.rejectedPoints, 1e9) ||
    Math.abs(value.accumulator.distanceMeters / 1000 - value.trip.distanceKm) > 1e-8 ||
    (value.accumulator.lastPoint !== null &&
      !addGpsPoint(createGpsAccumulator(), value.accumulator.lastPoint).accepted)
  )
    throw new Error('백그라운드 주행 기록을 확인해 주세요.');
  return value;
}

export function backgroundSnapshot(record: BackgroundTripRecord, now: number): ActiveTrip {
  return {
    ...record.trip,
    distanceKm: record.accumulator.distanceMeters / 1000,
    durationSeconds:
      record.phase === 'recording'
        ? Math.min(
            MAX_SECONDS,
            Math.max(
              record.trip.durationSeconds,
              record.segmentSeconds + Math.floor(Math.max(0, now - record.segmentStartedAt) / 1000),
            ),
          )
        : record.trip.durationSeconds,
  };
}

/** One durable writer for task batches and UI commands. GPS never writes the garage snapshot.
 * A completed garage trip ID wins over an interrupted journal cleanup after a process crash.
 */
export function createBackgroundTripJournal(storage: JournalStorage, now: () => number = Date.now) {
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(record: BackgroundTripRecord | null) => void>();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  const read = async () => {
    const raw = await storage.getItem(BACKGROUND_TRIP_KEY);
    return raw === null ? null : parseBackgroundTrip(raw);
  };
  const write = async (record: BackgroundTripRecord | null) => {
    if (record) {
      parseBackgroundTrip(JSON.stringify(record));
      await storage.setItem(BACKGROUND_TRIP_KEY, JSON.stringify(record));
    } else await storage.removeItem(BACKGROUND_TRIP_KEY);
    for (const listener of listeners) {
      try {
        listener(record);
      } catch {
        /* Observers cannot invalidate a durable write. */
      }
    }
    return record;
  };
  const garage = async () => {
    const raw = await storage.getItem(GARAGE_KEY);
    if (raw === null) throw new Error('차량 기록을 먼저 저장해 주세요.');
    const result = readLocalSnapshot(raw);
    if (!result.parsed.ok) throw new Error('차량 기록을 복구한 뒤 위치 기록을 재개해 주세요.');
    return { scope: result.scope, state: result.parsed.state };
  };
  const sameTrip = (left: ActiveTrip, right: ActiveTrip) =>
    left.id === right.id &&
    left.vehicleId === right.vehicleId &&
    left.startedAt === right.startedAt &&
    left.origin === right.origin &&
    left.destination === right.destination &&
    left.planId === right.planId;
  const matches = (record: BackgroundTripRecord, binding: TripBinding) =>
    record.scope === binding.scope && record.trip.id === binding.tripId;
  const pauseRecord = (
    record: BackgroundTripRecord,
    observedOnly = false,
  ): BackgroundTripRecord => ({
    ...record,
    trip: observedOnly ? record.trip : backgroundSnapshot(record, now()),
    phase: record.phase === 'cancelled' ? 'cancelled' : 'paused',
    accumulator: { ...record.accumulator, lastPoint: null },
  });
  const current = async (record: BackgroundTripRecord) => {
    const saved = await garage();
    if (
      saved.scope === record.scope &&
      saved.state.trips.some((trip) => trip.id === record.trip.id)
    ) {
      await write(null);
      return false;
    }
    const active = saved.state.activeTrip;
    return (
      saved.scope === record.scope &&
      !!active &&
      sameTrip(active, record.trip) &&
      saved.state.vehicles.some((vehicle) => vehicle.id === record.trip.vehicleId)
    );
  };
  return {
    subscribe(listener: (record: BackgroundTripRecord | null) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => serial(read),
    restore(binding: TripBinding) {
      return serial(async () => {
        let record = await read();
        if (record && !matches(record, binding)) {
          await storage.setItem(
            archivedKey(record.scope),
            JSON.stringify(pauseRecord(record, true)),
          );
          await write(null);
          record = null;
        }
        if (!record) {
          const archived = await storage.getItem(archivedKey(binding.scope));
          if (archived) {
            const candidate = parseBackgroundTrip(archived);
            if (matches(candidate, binding)) record = candidate;
          }
        }
        if (!record) return null;
        if (!(await current(record))) {
          if (await read()) await write(pauseRecord(record, true));
          return null;
        }
        await write(record);
        await storage.removeItem(archivedKey(binding.scope));
        return record;
      });
    },
    begin(scope: string | null, trip: ActiveTrip) {
      return serial(async () => {
        const saved = await garage();
        if (
          saved.scope !== scope ||
          !saved.state.activeTrip ||
          !sameTrip(saved.state.activeTrip, trip)
        )
          throw new Error('기록할 계정과 차량이 바뀌었어요. 다시 확인해 주세요.');
        let previous = await read();
        if (previous && !matches(previous, { scope, tripId: trip.id })) {
          // The garage transition already validated the new active trip. Quarantine an old
          // owner journal instead of blocking every subsequent account from recording.
          await storage.setItem(
            archivedKey(previous.scope),
            JSON.stringify(pauseRecord(previous, true)),
          );
          await write(null);
          previous = null;
        }
        if (previous && !sameTrip(previous.trip, trip))
          throw new Error('기존 주행의 차량과 목적지를 확인해 주세요.');
        if (previous?.phase === 'cancelled')
          throw new Error('취소한 주행은 다시 시작할 수 없어요.');
        const restored = previous ? backgroundSnapshot(previous, now()) : trip;
        const duration = Math.max(trip.durationSeconds, restored.durationSeconds);
        const distance = Math.max(trip.distanceKm, restored.distanceKm);
        const record: BackgroundTripRecord = {
          version: 1,
          scope,
          trip: { ...trip, durationSeconds: duration, distanceKm: distance },
          phase: 'recording',
          accumulator: createGpsAccumulator(distance * 1000),
          segmentStartedAt: now(),
          segmentSeconds: duration,
          watermark: now() - 1,
        };
        await write(record);
        return record;
      });
    },
    append(points: readonly GpsPoint[]) {
      return serial(async () => {
        let record = await read();
        if (!record || record.phase !== 'recording') return record;
        if (!(await current(record))) {
          if (await read()) await write(pauseRecord(record));
          return null;
        }
        for (const point of [...points].sort((a, b) => a.timestamp - b.timestamp)) {
          // Old task deliveries cannot enter a resumed segment, and repeated batches cannot add twice.
          if (
            !Number.isFinite(point.timestamp) ||
            point.timestamp <= record.watermark ||
            point.timestamp < record.segmentStartedAt ||
            point.timestamp > now() + 30_000
          )
            continue;
          const gap = point.timestamp - record.watermark > GPS_MAX_GAP_MS;
          if (gap)
            record = {
              ...record,
              segmentStartedAt: point.timestamp,
              segmentSeconds: record.trip.durationSeconds,
              accumulator: { ...record.accumulator, lastPoint: null },
            };
          const update = addGpsPoint(record.accumulator, point);
          record = { ...record, accumulator: update.accumulator, watermark: point.timestamp };
          record.trip = backgroundSnapshot(record, point.timestamp);
        }
        await write(record);
        return record;
      });
    },
    pause(binding: TripBinding, observedOnly = false) {
      return serial(async () => {
        const record = await read();
        if (!record || !matches(record, binding)) return null;
        const paused = pauseRecord(record, observedOnly);
        await write(paused);
        return paused;
      });
    },
    cancel(binding: TripBinding) {
      return serial(async () => {
        const record = await read();
        if (!record || !matches(record, binding)) return null;
        const cancelled = { ...pauseRecord(record), phase: 'cancelled' as const };
        await write(cancelled);
        return cancelled;
      });
    },
    clear(binding: TripBinding) {
      return serial(async () => {
        const record = await read();
        if (record && matches(record, binding)) await write(null);
        const archived = await storage.getItem(archivedKey(binding.scope));
        if (archived && matches(parseBackgroundTrip(archived), binding))
          await storage.removeItem(archivedKey(binding.scope));
      });
    },
  };
}
