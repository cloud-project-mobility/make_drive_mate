import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createInitialState } from '../domain/state';
import { applyStateTransaction } from '../domain/stateTransaction';
import type { ActionResult, AppAction, AppState, StorageError } from '../domain/types';
import { cancelAllDepartures, initializeDepartureNotifications } from '../services/notifications';
import { createPersistenceQueue } from '../services/localPersistence';

import {
  GARAGE_KEY,
  GarageSwitchError,
  releaseRestoredGarage,
  localSnapshot,
  nextLocalGarage,
  readLocalSnapshot,
} from '../services/deviceGarage';

export const STORAGE_KEY = GARAGE_KEY;

interface AppContextValue {
  state: AppState;
  ready: boolean;
  getCurrentState: () => AppState;
  /** Local owner marker only; never an authentication token. */
  getGarageScope: () => string | null;
  /** Resolves only after the current snapshot is durable, or reports the storage failure. */
  flushStorage: () => Promise<ActionResult>;
  /** Prevent account replacement while a native recorder commit awaits durable storage. */
  holdGarageChanges: () => () => void;
  error: StorageError | null;
  /** Original unreadable bytes, available for an explicit backup/export. */
  recoveryData: string | null;
  dispatch: (action: AppAction, options?: { expectedState: AppState }) => ActionResult;
  selectAccountGarage: (origin: string, userId: string, current: () => boolean) => Promise<void>;
  retryStorage: () => Promise<void>;
  /** Backs up corrupt bytes before starting over; a failed backup blocks reset. */
  discardCorruptData: () => Promise<ActionResult>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState(createInitialState);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<StorageError | null>(null);
  const [recoveryData, setRecoveryData] = useState<string | null>(null);
  const stateRef = useRef(state);
  const readyRef = useRef(false);
  const getCurrentState = useCallback(() => stateRef.current, []);
  const errorRef = useRef<StorageError | null>(null);
  const recoveryRef = useRef<string | null>(null);
  const mounted = useRef(true);
  const loadSequence = useRef(0);
  const localScope = useRef<string | null>(null);
  const getGarageScope = useCallback(() => localScope.current, []);
  const changingGarage = useRef(false);
  const garageHolds = useRef(0);
  const holdGarageChanges = useCallback(() => {
    garageHolds.current += 1;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        garageHolds.current -= 1;
      }
    };
  }, []);
  const restoredArchive = useRef<string | null>(null);

  const reportError = useCallback((value: StorageError | null) => {
    errorRef.current = value;
    if (mounted.current) setError(value);
  }, []);

  const persistence = useRef<ReturnType<typeof createPersistenceQueue> | null>(null);
  const persist = useCallback(
    (snapshot: string) => {
      persistence.current ??= createPersistenceQueue(
        async (value) => {
          const scope = restoredArchive.current;
          await AsyncStorage.setItem(STORAGE_KEY, value);
          // All later account switches flush this same queue before archiving a garage.
          if (scope && scope === localScope.current) {
            try {
              await releaseRestoredGarage(scope, AsyncStorage);
              if (scope === restoredArchive.current) restoredArchive.current = null;
            } catch {
              // The active snapshot is durable; retry redundant-archive cleanup on the next save.
            }
          }
        },
        () => {
          if (errorRef.current?.kind === 'save') reportError(null);
        },
        () =>
          reportError({
            kind: 'save',
            message:
              '기기에 저장하지 못했어요. 지금 보이는 변경사항은 메모리에만 있어요. 저장을 다시 시도하기 전 앱을 닫으면 사라질 수 있어요.',
          }),
      );
      return persistence.current.enqueue(localSnapshot(snapshot, localScope.current));
    },
    [reportError],
  );

  const queueSave = useCallback(
    (snapshot: AppState) => {
      void persist(JSON.stringify(snapshot));
    },
    [persist],
  );

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    readyRef.current = false;
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (!mounted.current || sequence !== loadSequence.current) return;
      if (raw === null) {
        localScope.current = null;
        const initial = createInitialState();
        stateRef.current = initial;
        setState(initial);
        recoveryRef.current = null;
        setRecoveryData(null);
        reportError(null);
      } else {
        const { parsed: result, scope } = readLocalSnapshot(raw);
        localScope.current = scope;
        restoredArchive.current = scope;
        if (result.ok) {
          stateRef.current = result.state;
          setState(result.state);
          recoveryRef.current = null;
          setRecoveryData(null);
          reportError(null);
          if (result.migrated) queueSave(result.state);
        } else {
          recoveryRef.current = raw;
          setRecoveryData(raw);
          reportError({ kind: 'corrupt', message: result.error });
        }
      }
    } catch {
      if (sequence === loadSequence.current)
        reportError({
          kind: 'load',
          message:
            '기기의 저장소를 열지 못했어요. 기존 데이터를 보호하기 위해 변경을 잠시 멈췄어요. 다시 불러와 주세요.',
        });
    } finally {
      if (mounted.current && sequence === loadSequence.current) {
        readyRef.current = true;
        setReady(true);
      }
    }
  }, [queueSave, reportError]);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    // Start storage hydration after mount; React Strict Mode's discarded mount cannot apply it.
    void Promise.resolve().then(() => {
      if (!cancelled) return load();
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      loadSequence.current += 1;
    };
  }, [load]);

  useEffect(() => {
    // Registers foreground presentation only; never asks for permission during startup.
    void initializeDepartureNotifications().catch(() => undefined);
  }, []);

  const dispatch = useCallback(
    (action: AppAction, options?: { expectedState: AppState }): ActionResult => {
      if (!readyRef.current || changingGarage.current)
        return { ok: false, error: '저장된 데이터를 불러오는 중이에요.' };
      if (errorRef.current?.kind === 'load' || errorRef.current?.kind === 'corrupt')
        return { ok: false, error: '기존 데이터를 먼저 복구하거나 백업 후 초기화해 주세요.' };
      try {
        const next = applyStateTransaction(stateRef.current, action, options?.expectedState);
        stateRef.current = next.state;
        setState(next.state);
        void persist(next.serialized);
        return { ok: true };
      } catch (cause) {
        return {
          ok: false,
          error: cause instanceof Error ? cause.message : '변경사항을 적용하지 못했어요.',
        };
      }
    },
    [persist],
  );

  const flushStorage = useCallback(async (): Promise<ActionResult> => {
    if (
      !readyRef.current ||
      changingGarage.current ||
      errorRef.current?.kind === 'load' ||
      errorRef.current?.kind === 'corrupt'
    )
      return { ok: false, error: '기기 저장 상태를 확인한 뒤 다시 시도해 주세요.' };
    await persist(JSON.stringify(stateRef.current));
    return errorRef.current ? { ok: false, error: errorRef.current.message } : { ok: true };
  }, [persist]);

  const selectAccountGarage = useCallback(
    async (origin: string, userId: string, current: () => boolean) => {
      const target = JSON.stringify([origin, userId]);
      if (garageHolds.current > 0)
        throw new Error('주행 기록 저장을 마친 뒤 계정을 전환해 주세요.');
      if (!readyRef.current || changingGarage.current || errorRef.current)
        throw new Error('기기 저장 상태를 확인한 뒤 다시 로그인해 주세요.');
      if (target === localScope.current) return;
      const previous = localScope.current;
      const original = stateRef.current;
      if (encodeURIComponent(target).length > 4000)
        throw new Error('계정 식별 정보를 확인해 주세요.');
      if (!previous && original.activeTrip) {
        // Adopting the current device garage changes no active recording or selection.
        localScope.current = target;
        await persist(JSON.stringify(original));
        if (errorRef.current || !current()) {
          localScope.current = null;
          await persist(JSON.stringify(stateRef.current));
          throw new Error('로그인 또는 기기 저장 상태가 바뀌었어요. 다시 시도해 주세요.');
        }
        return;
      }
      if (previous && original.activeTrip)
        throw new Error('진행 중인 주행을 마친 뒤 다른 계정으로 전환해 주세요.');
      changingGarage.current = true;
      let cancellingAlarms = false;
      try {
        // Flush this account's last write before archiving it or replacing the active key.
        await persist(JSON.stringify(original));
        if (errorRef.current || !current())
          throw new GarageSwitchError('기기 상태가 바뀌어 계정 전환을 멈췄어요.');
        const next = previous
          ? await nextLocalGarage({ scope: previous, state: original }, target, AsyncStorage)
          : original;
        if (!current())
          throw new GarageSwitchError('로그인 요청이 바뀌었어요. 다시 시도해 주세요.');
        if (previous && original.plans.length) {
          cancellingAlarms = true;
          await cancelAllDepartures();
        }
        if (!current())
          throw new GarageSwitchError('로그인 요청이 바뀌었어요. 다시 시도해 주세요.');
        await AsyncStorage.setItem(STORAGE_KEY, localSnapshot(JSON.stringify(next), target));
        if (!current()) {
          await AsyncStorage.setItem(
            STORAGE_KEY,
            localSnapshot(JSON.stringify(original), previous),
          );
          throw new GarageSwitchError('로그인 요청이 바뀌었어요. 다시 시도해 주세요.');
        }
        localScope.current = target;
        restoredArchive.current = target;
        stateRef.current = next;
        setState(next);
      } catch (cause) {
        const message =
          cause instanceof GarageSwitchError
            ? cause.message
            : '기기에 차량 기록을 보관하지 못했어요. 저장 공간을 확인해 주세요.';
        throw new Error(
          cancellingAlarms ? message + ' 해제된 출발 알림은 다시 켜 주세요.' : message,
        );
      } finally {
        changingGarage.current = false;
      }
    },
    [persist],
  );

  const retryStorage = useCallback(async () => {
    if (errorRef.current?.kind === 'save') {
      await persist(JSON.stringify(stateRef.current));
    } else {
      setReady(false);
      await load();
    }
  }, [persist, load]);

  const discardCorruptData = useCallback(async (): Promise<ActionResult> => {
    const original = recoveryRef.current;
    if (errorRef.current?.kind !== 'corrupt' || original === null)
      return { ok: false, error: '초기화할 손상 데이터가 없어요. 저장소를 다시 불러와 주세요.' };
    readyRef.current = false;
    setReady(false);
    try {
      await AsyncStorage.setItem(`${STORAGE_KEY}:recovery:${Date.now()}`, original);
      const initial = createInitialState();
      await AsyncStorage.setItem(
        STORAGE_KEY,
        localSnapshot(JSON.stringify(initial), localScope.current),
      );
      stateRef.current = initial;
      setState(initial);
      recoveryRef.current = null;
      setRecoveryData(null);
      reportError(null);
      return { ok: true };
    } catch {
      const message =
        '원본 데이터의 백업 또는 초기화에 실패했어요. 기존 데이터는 보호하고 있어요. 다시 시도해 주세요.';
      reportError({ kind: 'corrupt', message });
      return { ok: false, error: message };
    } finally {
      readyRef.current = true;
      setReady(true);
    }
  }, [reportError]);

  return (
    <AppContext.Provider
      value={{
        state,
        ready,
        error,
        recoveryData,
        dispatch,
        selectAccountGarage,
        getCurrentState,
        getGarageScope,
        flushStorage,
        holdGarageChanges,
        retryStorage,
        discardCorruptData,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used within AppProvider');
  return value;
}
