import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundTripJournal,
  BACKGROUND_TRIP_KEY,
  parseBackgroundTrip,
} from '../services/backgroundTripJournal';
import { GARAGE_KEY, localSnapshot } from '../services/deviceGarage';
import { createInitialState, appReducer } from './state';
import type { AppState } from './types';

const start = Date.parse('2026-12-02T00:00:00Z');
const scopeA = JSON.stringify(['https://example.test', 'account-a']);
const scopeB = JSON.stringify(['https://example.test', 'account-b']);
function initial(tripId = 'trip-a'): AppState {
  return {
    ...createInitialState(),
    onboarded: true,
    vehicles: [
      {
        id: 'car',
        name: 'Fixture',
        model: 'Fixture',
        powertrain: 'ICE',
        odometerKm: 1000,
        createdAt: new Date(start).toISOString(),
      },
    ],
    selectedVehicleId: 'car',
    activeTrip: {
      id: tripId,
      vehicleId: 'car',
      startedAt: new Date(start).toISOString(),
      distanceKm: 0,
      durationSeconds: 0,
    },
  };
}
function fixture() {
  const items = new Map<string, string>();
  let now = start;
  let fail = false;
  const storage = {
    async getItem(key: string) {
      return items.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      if (fail && key === BACKGROUND_TRIP_KEY) throw new Error('fixture storage failure');
      items.set(key, value);
    },
    async removeItem(key: string) {
      items.delete(key);
    },
  };
  const setGarage = (state: AppState, scope = scopeA) =>
    items.set(GARAGE_KEY, localSnapshot(JSON.stringify(state), scope));
  setGarage(initial());
  const journal = createBackgroundTripJournal(storage, () => now);
  return {
    items,
    storage,
    journal,
    setGarage,
    time: (value: number) => {
      now = value;
    },
    fail: (value: boolean) => {
      fail = value;
    },
  };
}
const point = (offset: number, latitude: number) => ({
  latitude,
  longitude: 127,
  accuracy: 5,
  timestamp: start + offset,
});
const binding = { scope: scopeA, tripId: 'trip-a' };

test('native batches are ordered and repeated deliveries never add distance twice', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  f.time(start + 3000);
  const first = await f.journal.append([
    point(3000, 37.001),
    point(1000, 37),
    point(2000, 37.0005),
  ]);
  assert.ok(first!.trip.distanceKm > 0.1 && first!.trip.distanceKm < 0.12);
  const duplicate = await f.journal.append([point(1000, 37), point(3000, 37.001)]);
  assert.equal(duplicate!.trip.distanceKm, first!.trip.distanceKm);
  assert.equal(duplicate!.accumulator.acceptedPoints, 3);
});

test('pause is a serialized barrier and resume excludes stale fixes and off-recording distance', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  f.time(start + 3000);
  const first = await f.journal.append([point(1000, 37), point(3000, 37.001)]);
  await f.journal.pause(binding);
  assert.equal(
    (await f.journal.append([point(4000, 37.0015)]))!.trip.distanceKm,
    first!.trip.distanceKm,
  );
  f.time(start + 10000);
  await f.journal.begin(scopeA, first!.trip);
  f.time(start + 13000);
  const resumed = await f.journal.append([
    point(5000, 37.5),
    point(11000, 37.1),
    point(13000, 37.101),
  ]);
  assert.ok(resumed!.trip.distanceKm > 0.2 && resumed!.trip.distanceKm < 0.24);
});

test('account mismatch quarantines the old journal and never blocks or contaminates a new account', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  f.time(start + 3000);
  const first = await f.journal.append([point(1000, 37), point(3000, 37.001)]);
  const other = initial('trip-b');
  f.setGarage(other, scopeB);
  assert.equal(await f.journal.append([point(4000, 37.002)]), null);
  f.time(start + 10000);
  const next = await f.journal.begin(scopeB, other.activeTrip!);
  assert.equal(next.scope, scopeB);
  assert.equal(next.trip.distanceKm, 0);
  f.setGarage(initial(), scopeA);
  const restored = await f.journal.restore(binding);
  assert.equal(restored!.phase, 'paused');
  assert.equal(restored!.trip.distanceKm, first!.trip.distanceKm);
  assert.equal(restored!.scope, scopeA);
});

test('cancel tombstone survives pause and restart, and cannot be resumed', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  await f.journal.cancel(binding);
  await f.journal.pause(binding);
  const next = createBackgroundTripJournal(f.storage, () => start + 1000);
  assert.equal((await next.restore(binding))!.phase, 'cancelled');
  await assert.rejects(next.begin(scopeA, initial().activeTrip!), /취소한 주행/);
});

test('crash after durable trip commit and before journal cleanup cannot add mileage twice', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  f.time(start + 3000);
  await f.journal.append([point(1000, 37), point(3000, 37.001)]);
  const record = (await f.journal.pause(binding))!;
  const completed = appReducer(initial(), {
    type: 'ADD_TRIP',
    trip: { ...record.trip, endedAt: new Date(start + 3000).toISOString(), source: 'gps' },
  });
  f.setGarage(completed);
  const restarted = createBackgroundTripJournal(f.storage, () => start + 60000);
  assert.equal(await restarted.restore(binding), null);
  assert.equal(await restarted.append([point(4000, 37.002)]), null);
  assert.equal(completed.trips.length, 1);
  assert.equal(
    completed.vehicles[0].odometerKm,
    Math.round((1000 + record.trip.distanceKm) * 1000) / 1000,
  );
  assert.equal(f.items.has(BACKGROUND_TRIP_KEY), false);
});

test('a rejected journal write preserves its previous watermark and retry adds once', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  f.time(start + 3000);
  const original = f.items.get(BACKGROUND_TRIP_KEY);
  f.fail(true);
  await assert.rejects(f.journal.append([point(1000, 37), point(3000, 37.001)]));
  assert.equal(f.items.get(BACKGROUND_TRIP_KEY), original);
  f.fail(false);
  const retry = await f.journal.append([point(1000, 37), point(3000, 37.001)]);
  assert.ok(retry!.trip.distanceKm > 0.1 && retry!.trip.distanceKm < 0.12);
});

test('stopped-process recovery and long GPS gaps do not infer overnight duration or travel', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  f.time(start + 3000);
  const recorded = await f.journal.append([point(1000, 37), point(3000, 37.001)]);
  f.time(start + 86400000);
  const paused = await f.journal.pause(binding, true);
  assert.equal(paused!.trip.durationSeconds, recorded!.trip.durationSeconds);
  assert.equal(paused!.trip.distanceKm, recorded!.trip.distanceKm);
  await f.journal.begin(scopeA, paused!.trip);
  f.time(start + 86460000);
  const afterGap = await f.journal.append([point(86460000, 38)]);
  assert.equal(afterGap!.trip.durationSeconds, paused!.trip.durationSeconds);
  assert.equal(afterGap!.trip.distanceKm, paused!.trip.distanceKm);
});

test('invalid persisted journal remains available for recovery instead of being overwritten', async () => {
  const f = fixture();
  f.items.set(BACKGROUND_TRIP_KEY, '{broken');
  await assert.rejects(f.journal.begin(scopeA, initial().activeTrip!));
  assert.equal(f.items.get(BACKGROUND_TRIP_KEY), '{broken');
  assert.throws(() => parseBackgroundTrip(JSON.stringify({ version: 1, trip: {} })));
});

test('replaced trip metadata cannot inherit another trip GPS even when its identifier is reused', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  f.time(start + 3000);
  await f.journal.append([point(1000, 37), point(3000, 37.001)]);
  const replaced = initial();
  replaced.activeTrip!.destination = 'Different destination';
  f.setGarage(replaced);
  assert.equal(await f.journal.append([point(4000, 37.002)]), null);
  await assert.rejects(f.journal.begin(scopeA, replaced.activeTrip!), /목적지/);
  assert.equal((await f.journal.read())!.trip.destination, undefined);
});

test('stale cleanup leaves a different archived trip owned by the same account intact', async () => {
  const f = fixture();
  await f.journal.begin(scopeA, initial().activeTrip!);
  const other = initial('trip-b');
  f.setGarage(other, scopeB);
  await f.journal.begin(scopeB, other.activeTrip!);
  await f.journal.clear({ scope: scopeA, tripId: 'old-finished-trip' });
  f.setGarage(initial(), scopeA);
  assert.equal((await f.journal.restore(binding))!.trip.id, 'trip-a');
});
