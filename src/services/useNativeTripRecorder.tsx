import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { addGpsPoint, createGpsAccumulator } from '../domain/gps';
import { createId } from '../domain/helpers';
import { canFinishTripAt, createTripClock } from '../domain/tripClock';
import type { ActionResult, ActiveTrip, Trip } from '../domain/types';
import { useApp } from '../state/AppProvider';
import { useBackend } from '../state/BackendProvider';
import { RecorderContext, type RecorderStatus } from './tripRecorderContext';
import { nativeTripCapture } from './nativeTripCapture';
import {
  backgroundSnapshot,
  type BackgroundTripRecord,
  type TripBinding,
} from './backgroundTripJournal';
import { watchForegroundPosition } from './locationWatcher';

export function NativeTripRecorderProvider({ children }: { children: React.ReactNode }) {
  const {
    state,
    ready,
    dispatch,
    getCurrentState,
    getGarageScope,
    flushStorage,
    holdGarageChanges,
  } = useApp();
  const { client } = useBackend();
  const garageScope = getGarageScope();
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [activeTrip, setActiveTrip] = useState<ActiveTrip | null>(null);
  const [distanceKm, setDistanceKm] = useState(0);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [position, setPosition] = useState<{
    latitude: number;
    longitude: number;
    timestamp: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backgroundActive, setBackgroundActive] = useState(false);
  const [backgroundNotice, setBackgroundNotice] = useState<string | null>(null);
  const mounted = useRef(true);
  const statusRef = useRef<RecorderStatus>('idle');
  const activeRef = useRef<ActiveTrip | null>(null);
  const binding = useRef<TripBinding | null>(null);
  const mode = useRef<'background' | 'foreground' | null>(null);
  const sequence = useRef(0);
  const committing = useRef(false);
  const hydrated = useRef(false);
  const hydratedScope = useRef<string | null | undefined>(undefined);
  const settlement = useRef<{
    kind: 'finish' | 'cancel';
    trip: ActiveTrip;
    target: TripBinding | null;
    release: () => void;
  } | null>(null);
  const clock = useRef(createTripClock());
  const accumulator = useRef(createGpsAccumulator());
  const watcher = useRef<Location.LocationSubscription | null>(null);
  const lifecycle = useRef<Promise<unknown>>(Promise.resolve());
  const backendIdentity = useRef(client);

  const changeStatus = useCallback((next: RecorderStatus) => {
    statusRef.current = next;
    if (mounted.current) {
      setStatus(next);
      setBackgroundActive(next === 'recording' && mode.current === 'background');
    }
  }, []);
  const removeWatcher = useCallback(() => {
    watcher.current?.remove();
    watcher.current = null;
  }, []);
  const snapshot = useCallback(
    (): ActiveTrip | null =>
      activeRef.current
        ? {
            ...activeRef.current,
            distanceKm: accumulator.current.distanceMeters / 1000,
            durationSeconds: Math.max(activeRef.current.durationSeconds, clock.current.elapsed()),
          }
        : null,
    [],
  );
  const display = useCallback((trip: ActiveTrip) => {
    activeRef.current = trip;
    if (mounted.current) {
      setActiveTrip(trip);
      setDistanceKm(trip.distanceKm);
      setDurationSeconds(trip.durationSeconds);
    }
  }, []);
  const checkpoint = useCallback(() => {
    const trip = snapshot();
    if (!trip || getCurrentState().activeTrip?.id !== trip.id) return;
    const result = dispatch({ type: 'UPDATE_ACTIVE_TRIP', trip });
    if (result.ok) display(trip);
    else if (mounted.current) setError(result.error);
  }, [dispatch, display, getCurrentState, snapshot]);
  const applyRecord = useCallback(
    (record: BackgroundTripRecord, running: boolean) => {
      const current = getCurrentState().activeTrip;
      if (
        !current ||
        record.scope !== getGarageScope() ||
        record.trip.id !== current.id ||
        record.trip.vehicleId !== current.vehicleId ||
        record.trip.startedAt !== current.startedAt ||
        record.trip.origin !== current.origin ||
        record.trip.destination !== current.destination ||
        record.trip.planId !== current.planId
      )
        return;
      const durable = running ? backgroundSnapshot(record, Date.now()) : record.trip;
      const trip = {
        ...durable,
        distanceKm: Math.max(current.distanceKm, durable.distanceKm),
        durationSeconds: Math.max(current.durationSeconds, durable.durationSeconds),
      };
      accumulator.current = { ...record.accumulator, distanceMeters: trip.distanceKm * 1000 };
      clock.current.reset(trip.durationSeconds);
      if (running) clock.current.resume();
      display(trip);
      dispatch({ type: 'UPDATE_ACTIVE_TRIP', trip });
      const point = record.accumulator.lastPoint;
      if (mounted.current) {
        setAccuracy(point?.accuracy ?? null);
        setPosition(
          point
            ? { latitude: point.latitude, longitude: point.longitude, timestamp: point.timestamp }
            : null,
        );
      }
    },
    [dispatch, display, getCurrentState, getGarageScope],
  );
  const pauseAsync = useCallback(async () => {
    sequence.current += 1;
    removeWatcher();
    clock.current.pause();
    checkpoint();
    accumulator.current = { ...accumulator.current, lastPoint: null };
    changeStatus(activeRef.current ? 'paused' : 'idle');
    const target = binding.current;
    if (!target) return;
    const operation = nativeTripCapture.pause(target).then((record) => {
      if (record && activeRef.current?.id === record.trip.id) applyRecord(record, false);
    });
    lifecycle.current = operation;
    await operation;
  }, [applyRecord, changeStatus, checkpoint, removeWatcher]);
  const pause = useCallback(() => {
    void pauseAsync().catch(() => {
      if (mounted.current)
        setError(
          '위치 기록 중지 또는 저장을 확인하지 못했어요. 앱을 닫지 말고 다시 시도해 주세요.',
        );
    });
  }, [pauseAsync]);

  const clearDisplay = useCallback(() => {
    activeRef.current = null;
    binding.current = null;
    mode.current = null;
    if (mounted.current) {
      setActiveTrip(null);
      setPosition(null);
      setAccuracy(null);
      setError(null);
    }
    changeStatus('idle');
  }, [changeStatus]);

  useEffect(
    () =>
      nativeTripCapture.subscribe(
        (record) => {
          if (
            !mounted.current ||
            !record ||
            mode.current !== 'background' ||
            statusRef.current !== 'recording' ||
            binding.current?.scope !== record.scope ||
            binding.current.tripId !== record.trip.id ||
            getGarageScope() !== record.scope
          )
            return;
          applyRecord(record, record.phase === 'recording');
          if (record.phase !== 'recording') changeStatus('paused');
        },
        (message) => {
          if (!mounted.current) return;
          clock.current.pause();
          changeStatus(activeRef.current ? 'paused' : 'idle');
          setError(message);
        },
      ),
    [applyRecord, changeStatus, getGarageScope],
  );

  useEffect(() => {
    if (
      !ready ||
      settlement.current ||
      (hydrated.current &&
        hydratedScope.current === garageScope &&
        state.activeTrip?.id === activeRef.current?.id)
    )
      return;
    hydrated.current = true;
    hydratedScope.current = garageScope;
    const version = ++sequence.current;
    removeWatcher();
    mode.current = null;
    const restored = state.activeTrip;
    activeRef.current = restored;
    setActiveTrip(restored);
    accumulator.current = createGpsAccumulator((restored?.distanceKm ?? 0) * 1000);
    clock.current.reset(restored?.durationSeconds ?? 0);
    setDistanceKm(restored?.distanceKm ?? 0);
    setDurationSeconds(restored?.durationSeconds ?? 0);
    setPosition(null);
    setAccuracy(null);
    changeStatus(restored ? 'requesting' : 'idle');
    if (!restored) {
      void nativeTripCapture.reconcileIdle(getGarageScope()).catch(() => {
        if (mounted.current)
          setError('이전 위치 기록 중지를 확인하지 못했어요. 앱을 다시 확인해 주세요.');
      });
      return;
    }
    const target = { scope: getGarageScope(), tripId: restored.id };
    binding.current = target;
    void nativeTripCapture
      .restore(target)
      .then(async (record) => {
        if (
          !mounted.current ||
          sequence.current !== version ||
          getCurrentState().activeTrip?.id !== restored.id
        )
          return;
        if (record?.phase === 'cancelled') {
          // A crash may occur after the durable cancel barrier but before the garage write.
          // Keep the same retryable settlement as an interactive cancel, including rerenders.
          committing.current = true;
          settlement.current = {
            kind: 'cancel',
            trip: restored,
            target,
            release: holdGarageChanges(),
          };
          changeStatus('paused');
          try {
            const discarded = dispatch({ type: 'DISCARD_ACTIVE_TRIP' });
            if (!discarded.ok) {
              settlement.current.release();
              settlement.current = null;
              throw new Error(discarded.error);
            }
            const stored = await flushStorage();
            if (!stored.ok) throw new Error(stored.error);
            await nativeTripCapture.clear(target).catch(() => undefined);
            settlement.current.release();
            settlement.current = null;
            clearDisplay();
          } finally {
            committing.current = false;
          }
          return;
        }
        if (record) {
          mode.current = record.phase === 'recording' ? 'background' : null;
          applyRecord(record, record.phase === 'recording');
        }
        changeStatus(record?.phase === 'recording' ? 'recording' : 'paused');
      })
      .catch(() => {
        if (mounted.current && sequence.current === version) {
          changeStatus('paused');
          setError('보관된 주행 기록을 확인하지 못했어요. 기록을 보존했으니 다시 시도해 주세요.');
        }
      });
  }, [
    state.activeTrip,
    ready,
    garageScope,
    applyRecord,
    changeStatus,
    clearDisplay,
    dispatch,
    flushStorage,
    getCurrentState,
    getGarageScope,
    holdGarageChanges,
    removeWatcher,
  ]);

  useEffect(() => {
    mounted.current = true;
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active' && statusRef.current === 'recording' && mode.current !== 'background')
        pause();
      if (next === 'active' && mode.current === 'background' && binding.current) {
        const version = sequence.current;
        void nativeTripCapture
          .restore(binding.current)
          .then((record) => {
            if (mounted.current && sequence.current === version && record) {
              applyRecord(record, record.phase === 'recording');
              changeStatus(record.phase === 'recording' ? 'recording' : 'paused');
            }
          })
          .catch(() => pause());
      }
    });
    return () => {
      mounted.current = false;
      sub.remove();
      settlement.current?.release();
      void pauseAsync().catch(() => undefined);
    };
  }, [applyRecord, changeStatus, pause, pauseAsync]);

  useEffect(() => {
    if (backendIdentity.current === client) return;
    backendIdentity.current = client;
    const target = binding.current;
    // Logout, account, server and session transitions never leave a detached native recorder running.
    void pauseAsync()
      .then(async () => {
        if (target && target.scope !== getGarageScope() && (await flushStorage()).ok)
          await nativeTripCapture.clear(target);
      })
      .catch(() => undefined);
  }, [client, flushStorage, getGarageScope, pauseAsync]);

  useEffect(() => {
    if (status !== 'recording') return;
    let ticks = 0;
    const timer = setInterval(() => {
      setDurationSeconds(clock.current.elapsed());
      if (++ticks % 5 === 0) checkpoint();
    }, 1000);
    return () => clearInterval(timer);
  }, [checkpoint, status]);

  const waitForForeground = useCallback(
    (version: number) =>
      new Promise<boolean>((resolve) => {
        if (AppState.currentState === 'active') return resolve(true);
        const started = Date.now();
        let timer: ReturnType<typeof setInterval>;
        const finish = (value: boolean) => {
          clearInterval(timer);
          listener.remove();
          resolve(value);
        };
        const listener = AppState.addEventListener('change', (next) => {
          if (next === 'active') finish(true);
        });
        timer = setInterval(() => {
          if (!mounted.current || sequence.current !== version || Date.now() - started > 120000)
            finish(false);
        }, 200);
      }),
    [],
  );

  const enable = useCallback(
    async (version: number): Promise<ActionResult> => {
      const trip = activeRef.current;
      if (!trip) return { ok: false, error: '재개할 주행을 확인해 주세요.' };
      await lifecycle.current.catch(() => undefined);
      const prepared = await nativeTripCapture.prepare();
      if (!(await waitForForeground(version)) || !mounted.current || sequence.current !== version) {
        if (mounted.current && sequence.current === version) changeStatus('paused');
        return { ok: false, error: '앱으로 돌아온 뒤 위치 기록을 다시 시작해 주세요.' };
      }
      setBackgroundNotice(prepared.notice);
      const target = { scope: getGarageScope(), tripId: trip.id };
      binding.current = target;
      const stored = await flushStorage();
      if (!stored.ok) {
        changeStatus('paused');
        setError(stored.error);
        return stored;
      }
      if (
        !mounted.current ||
        sequence.current !== version ||
        getCurrentState().activeTrip?.id !== trip.id
      )
        return { ok: false, error: '기록할 계정이나 차량이 바뀌었어요.' };
      if (prepared.enabled) {
        try {
          mode.current = 'background';
          const record = await nativeTripCapture.begin(target.scope, snapshot()!);
          if (!mounted.current || sequence.current !== version) {
            await nativeTripCapture.pause(target);
            return { ok: false, error: '위치 기록 시작이 취소됐어요.' };
          }
          applyRecord(record, true);
          changeStatus('recording');
          setError(null);
          return { ok: true };
        } catch {
          if (!mounted.current || sequence.current !== version)
            return { ok: false, error: '위치 기록 시작이 취소됐어요.' };
          setBackgroundNotice(
            '백그라운드 기록을 시작하지 못해 화면을 보고 있을 때만 기록해요. 다른 앱을 열면 일시 정지돼요.',
          );
        }
      }
      mode.current = 'foreground';
      accumulator.current = createGpsAccumulator((activeRef.current?.distanceKm ?? 0) * 1000);
      clock.current.reset(activeRef.current?.durationSeconds ?? 0);
      clock.current.resume();
      changeStatus('recording');
      try {
        const subscription = await watchForegroundPosition(
          (location) => {
            if (
              !mounted.current ||
              sequence.current !== version ||
              statusRef.current !== 'recording'
            )
              return;
            const result = addGpsPoint(accumulator.current, {
              latitude: location.coords.latitude,
              longitude: location.coords.longitude,
              accuracy: location.coords.accuracy,
              timestamp: location.timestamp,
            });
            accumulator.current = result.accumulator;
            setAccuracy(location.coords.accuracy);
            if (result.accepted || result.reason === 'noise') {
              setPosition({
                timestamp: location.timestamp,
                latitude: location.coords.latitude,
                longitude: location.coords.longitude,
              });
              setDistanceKm(result.accumulator.distanceMeters / 1000);
            }
          },
          () => {
            if (sequence.current === version) {
              pause();
              setError('위치 신호를 받을 수 없어 기록을 일시 정지했어요.');
            }
          },
        );
        if (!mounted.current || sequence.current !== version || statusRef.current !== 'recording') {
          subscription.remove();
          return { ok: false, error: '위치 요청이 중단됐어요.' };
        }
        watcher.current = subscription;
        setError(null);
        return { ok: true };
      } catch {
        pause();
        const message = '위치 기록을 시작하지 못했어요. 위치 권한과 GPS를 확인해 주세요.';
        setError(message);
        return { ok: false, error: message };
      }
    },
    [
      applyRecord,
      changeStatus,
      flushStorage,
      getCurrentState,
      getGarageScope,
      pause,
      snapshot,
      waitForForeground,
    ],
  );

  const permission = useCallback(
    async (version: number): Promise<ActionResult> => {
      try {
        const result = await Location.requestForegroundPermissionsAsync();
        if (!result.granted)
          return {
            ok: false,
            error: '기기 설정에서 앱을 사용하는 동안의 위치 접근을 허용해 주세요.',
          };
        if (!(await Location.hasServicesEnabledAsync()))
          return { ok: false, error: '기기의 위치 서비스를 켠 뒤 다시 시도해 주세요.' };
        if (!(await waitForForeground(version)))
          return { ok: false, error: '앱 화면으로 돌아온 뒤 다시 시도해 주세요.' };
        return { ok: true };
      } catch {
        return { ok: false, error: '기기의 위치 권한을 확인하지 못했어요.' };
      }
    },
    [waitForForeground],
  );

  const start = useCallback(
    async (
      vehicleId: string,
      locations: { origin?: string; destination?: string; planId?: string } = {},
    ): Promise<ActionResult> => {
      if (activeRef.current || statusRef.current === 'requesting' || committing.current)
        return { ok: false, error: '진행 중인 주행을 먼저 저장하거나 취소해 주세요.' };
      const startingScope = getGarageScope();
      const vehicle = getCurrentState().vehicles.find((row) => row.id === vehicleId);
      if (!vehicle) return { ok: false, error: '기록할 차량을 다시 선택해 주세요.' };
      const version = ++sequence.current;
      changeStatus('requesting');
      setError(null);
      setBackgroundNotice(null);
      const granted = await permission(version);
      if (!mounted.current || sequence.current !== version)
        return { ok: false, error: '위치 요청이 중단됐어요.' };
      if (
        getGarageScope() !== startingScope ||
        getCurrentState().vehicles.find((row) => row.id === vehicleId) !== vehicle
      ) {
        changeStatus('idle');
        return { ok: false, error: '기록할 계정이나 차량이 바뀌었어요.' };
      }
      if (!granted.ok) {
        changeStatus('error');
        setError(granted.error);
        return granted;
      }
      const trip: ActiveTrip = {
        id: createId('trip'),
        vehicleId,
        startedAt: new Date().toISOString(),
        distanceKm: 0,
        durationSeconds: 0,
        ...locations,
      };
      const begun = dispatch({ type: 'START_TRIP', trip });
      if (!begun.ok) {
        changeStatus('error');
        setError(begun.error);
        return begun;
      }
      display(trip);
      accumulator.current = createGpsAccumulator();
      clock.current.reset(0);
      setPosition(null);
      setAccuracy(null);
      return enable(version);
    },
    [changeStatus, dispatch, display, enable, getCurrentState, getGarageScope, permission],
  );
  const resume = useCallback(async (): Promise<ActionResult> => {
    if (!activeRef.current || committing.current || settlement.current)
      return { ok: false, error: '저장 또는 취소를 마친 뒤 다시 시작해 주세요.' };
    if (statusRef.current === 'requesting' || statusRef.current === 'recording')
      return { ok: false, error: '이미 위치 기록을 진행하고 있어요.' };
    const version = ++sequence.current;
    changeStatus('requesting');
    setError(null);
    const granted = await permission(version);
    if (!mounted.current || sequence.current !== version)
      return { ok: false, error: '위치 요청이 중단됐어요.' };
    if (!granted.ok) {
      changeStatus('paused');
      setError(granted.error);
      return granted;
    }
    return enable(version);
  }, [changeStatus, enable, permission]);

  const finish = useCallback(async (): Promise<ActionResult> => {
    if (
      (!activeRef.current && !settlement.current) ||
      committing.current ||
      statusRef.current === 'requesting'
    )
      return { ok: false, error: '저장할 주행을 확인해 주세요.' };
    if (settlement.current?.kind === 'cancel')
      return { ok: false, error: '진행 중인 취소를 먼저 마쳐 주세요.' };
    committing.current = true;
    try {
      if (!settlement.current) {
        await pauseAsync();
        const current = snapshot()!;
        const endedAt = new Date().toISOString();
        if (!canFinishTripAt(current.startedAt, current.durationSeconds, endedAt))
          throw new Error(
            '기기 시간이 바뀌었어요. 기록은 보존했으니 자동 날짜·시간 설정을 확인한 뒤 다시 저장해 주세요.',
          );
        const trip: Trip = { ...current, endedAt, source: 'gps' };
        settlement.current = {
          kind: 'finish',
          trip,
          target: binding.current,
          release: holdGarageChanges(),
        };
        const result = dispatch({ type: 'ADD_TRIP', trip });
        if (!result.ok) {
          settlement.current.release();
          settlement.current = null;
          throw new Error(result.error);
        }
      }
      const pending = settlement.current;
      // ADD_TRIP already succeeded in memory: retry only its durable write, never add mileage twice.
      const committed = getCurrentState().trips.find((trip) => trip.id === pending.trip.id);
      if (
        !committed ||
        committed.vehicleId !== pending.trip.vehicleId ||
        committed.distanceKm !== pending.trip.distanceKm
      )
        throw new Error('저장할 주행과 차량 정보를 다시 확인해 주세요.');
      const saved = await flushStorage();
      if (!saved.ok) throw new Error(saved.error);
      // Cleanup failure after durable commit is safe: recovery sees the completed stable trip ID.
      if (pending.target) await nativeTripCapture.clear(pending.target).catch(() => undefined);
      pending.release();
      settlement.current = null;
      clearDisplay();
      return { ok: true };
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : '주행 저장을 확인하지 못했어요. 기록을 보존했어요.';
      if (mounted.current) setError(message);
      return { ok: false, error: message };
    } finally {
      committing.current = false;
    }
  }, [
    clearDisplay,
    dispatch,
    flushStorage,
    getCurrentState,
    holdGarageChanges,
    pauseAsync,
    snapshot,
  ]);
  const cancel = useCallback(async () => {
    if (committing.current) throw new Error('주행 기록 처리를 마친 뒤 다시 시도해 주세요.');
    if (settlement.current?.kind === 'finish')
      throw new Error('저장 대기 중인 주행이에요. 저장을 다시 시도해 주세요.');
    committing.current = true;
    try {
      if (!settlement.current) {
        await pauseAsync();
        const current = snapshot();
        if (!current) return;
        const target = binding.current;
        if (target) await nativeTripCapture.cancel(target);
        settlement.current = {
          kind: 'cancel',
          trip: current,
          target,
          release: holdGarageChanges(),
        };
        const discarded = dispatch({ type: 'DISCARD_ACTIVE_TRIP' });
        if (!discarded.ok) {
          settlement.current.release();
          settlement.current = null;
          throw new Error(discarded.error);
        }
      }
      const pending = settlement.current;
      const saved = await flushStorage();
      if (!saved.ok) throw new Error(saved.error);
      if (pending.target) await nativeTripCapture.clear(pending.target).catch(() => undefined);
      pending.release();
      settlement.current = null;
      clearDisplay();
      if (mounted.current) {
        setDistanceKm(0);
        setDurationSeconds(0);
      }
    } catch (cause) {
      if (mounted.current)
        setError('주행 취소를 기기에 저장하지 못했어요. 저장 상태를 확인해 주세요.');
      throw cause;
    } finally {
      committing.current = false;
    }
  }, [clearDisplay, dispatch, flushStorage, holdGarageChanges, pauseAsync, snapshot]);
  const isBusy = useCallback(
    () =>
      !!activeRef.current ||
      statusRef.current === 'requesting' ||
      committing.current ||
      !!settlement.current,
    [],
  );
  return (
    <RecorderContext.Provider
      value={{
        status,
        activeTrip,
        distanceKm,
        durationSeconds,
        accuracy,
        position,
        error,
        backgroundActive,
        backgroundNotice,
        start,
        pause,
        resume,
        finish,
        cancel,
        isBusy,
      }}
    >
      {children}
    </RecorderContext.Provider>
  );
}
