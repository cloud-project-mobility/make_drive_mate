import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';
import * as gps from './gps';
import * as helpers from './helpers';
import * as tripClock from './tripClock';
import * as journal from '../services/backgroundTripJournal';
import { createInitialState, appReducer } from './state';
import type { ActionResult, ActiveTrip, AppAction, AppState } from './types';
import type { RecorderContextValue } from '../services/tripRecorderContext';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
function initial(active = true): AppState {
  const createdAt = new Date(Date.now() - 30000).toISOString();
  return {
    ...createInitialState(),
    onboarded: true,
    vehicles: [
      {
        id: 'car',
        name: 'Fixture car',
        model: 'Fixture',
        powertrain: 'ICE',
        odometerKm: 1000,
        createdAt,
      },
    ],
    selectedVehicleId: 'car',
    activeTrip: active
      ? { id: 'trip', vehicleId: 'car', startedAt: createdAt, distanceKm: 2, durationSeconds: 20 }
      : null,
  };
}

/** Execute the actual native controller with committed hook slots and the real reducer. */
function harness(state = initial(), phase: journal.BackgroundTripRecord['phase'] = 'paused') {
  type Slot = { value?: unknown; deps?: readonly unknown[]; cleanup?: () => void };
  const slots: Slot[] = [],
    effects: (() => void)[] = [];
  let cursor = 0,
    app = state,
    scope!: RecorderContextValue,
    holds = 0;
  let flushing: () => Promise<ActionResult> = async () => ({ ok: true });
  let nativeAvailable = true,
    foregroundGranted = true,
    clearFails = false;
  let backendClient = {};
  const calls = {
    begin: 0,
    pause: 0,
    cancel: 0,
    clear: 0,
    idle: 0,
    foregroundWatch: 0,
    foregroundRemove: 0,
    addTrip: 0,
    backgroundPrepare: 0,
  };
  const appListeners = new Set<(state: string) => void>();
  const recordListeners = new Set<(value: journal.BackgroundTripRecord | null) => void>();
  const appState = {
    currentState: 'active',
    addEventListener: (_name: string, listener: (state: string) => void) => {
      appListeners.add(listener);
      return { remove: () => appListeners.delete(listener) };
    },
  };
  const record = (
    trip: ActiveTrip,
    phase: journal.BackgroundTripRecord['phase'],
  ): journal.BackgroundTripRecord => ({
    version: 1,
    scope: 'account-a',
    trip,
    phase,
    accumulator: gps.createGpsAccumulator(trip.distanceKm * 1000),
    segmentSeconds: trip.durationSeconds,
    segmentStartedAt: Date.now(),
    watermark: Date.now(),
  });
  let saved = app.activeTrip ? record(app.activeTrip, phase) : null;
  const capture = {
    async prepare() {
      calls.backgroundPrepare++;
      return { enabled: nativeAvailable, notice: nativeAvailable ? null : 'foreground fallback' };
    },
    async begin(_scope: string, trip: ActiveTrip) {
      calls.begin++;
      saved = record(trip, 'recording');
      return saved;
    },
    async restore() {
      return saved;
    },
    async reconcileIdle() {
      calls.idle++;
    },
    async pause() {
      calls.pause++;
      if (saved) saved = { ...saved, phase: 'paused' };
      return saved;
    },
    async cancel() {
      calls.cancel++;
      if (saved) saved = { ...saved, phase: 'cancelled' };
      return saved;
    },
    async clear() {
      calls.clear++;
      if (clearFails) throw new Error('fixture cleanup failed');
      saved = null;
    },
    subscribe(listener: (value: journal.BackgroundTripRecord | null) => void) {
      recordListeners.add(listener);
      return () => recordListeners.delete(listener);
    },
  };
  const context = {
    getCurrentState: () => app,
    getGarageScope: () => 'account-a',
    flushStorage: () => flushing(),
    holdGarageChanges: () => {
      holds++;
      let done = false;
      return () => {
        if (!done) {
          done = true;
          holds--;
        }
      };
    },
    dispatch: (action: AppAction): ActionResult => {
      try {
        app = appReducer(app, action);
        if (action.type === 'ADD_TRIP') calls.addTrip++;
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'invalid' };
      }
    },
  };
  const changed = (before: readonly unknown[] | undefined, after: readonly unknown[]) =>
    !before || before.length !== after.length || after.some((x, i) => !Object.is(x, before[i]));
  const hooks = {
    createElement: (_type: unknown, props: { value: RecorderContextValue }) => props.value,
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!slots[index])
        slots[index] = { value: typeof initial === 'function' ? (initial as () => T)() : initial };
      return [
        slots[index].value as T,
        (next: T) => {
          slots[index].value = next;
        },
      ];
    },
    useRef<T>(initial: T) {
      const index = cursor++;
      slots[index] ??= { value: { current: initial } };
      return slots[index].value as { current: T };
    },
    useCallback<T>(value: T, deps: readonly unknown[]) {
      const index = cursor++;
      if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { value, deps };
      return slots[index].value as T;
    },
    useEffect(effect: () => (() => void) | void, deps: readonly unknown[]) {
      const index = cursor++,
        slot = slots[index] ?? (slots[index] = {});
      if (changed(slot.deps, deps)) {
        slot.deps = deps;
        effects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect() || undefined;
        });
      }
    },
  };
  const source = readFileSync(
    fileURLToPath(new URL('../services/useNativeTripRecorder.tsx', import.meta.url)),
    'utf8',
  );
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  }).outputText;
  const module = {
    exports: {} as {
      NativeTripRecorderProvider: (props: { children: null }) => RecorderContextValue;
    },
  };
  const requireModule = (name: string): unknown => {
    if (name === 'react') return { __esModule: true, default: hooks, ...hooks };
    if (name === 'react-native') return { AppState: appState };
    if (name === 'expo-location')
      return {
        requestForegroundPermissionsAsync: async () => ({ granted: foregroundGranted }),
        hasServicesEnabledAsync: async () => true,
      };
    if (name === '../domain/gps') return gps;
    if (name === '../domain/helpers') return helpers;
    if (name === '../domain/tripClock') return tripClock;
    if (name === '../state/AppProvider')
      return { useApp: () => ({ ...context, state: app, ready: true }) };
    if (name === '../state/BackendProvider')
      return { useBackend: () => ({ client: backendClient }) };
    if (name === './tripRecorderContext')
      return { RecorderContext: { Provider: Symbol('recorder') } };
    if (name === './nativeTripCapture') return { nativeTripCapture: capture };
    if (name === './backgroundTripJournal') return journal;
    if (name === './locationWatcher')
      return {
        watchForegroundPosition: async () => {
          calls.foregroundWatch++;
          return {
            remove: () => {
              calls.foregroundRemove++;
            },
          };
        },
      };
    throw new Error('Unexpected native recorder dependency: ' + name);
  };
  new Function('require', 'module', 'exports', 'setInterval', 'clearInterval', output)(
    requireModule,
    module,
    module.exports,
    () => 1,
    () => undefined,
  );
  const render = () => {
    cursor = 0;
    scope = module.exports.NativeTripRecorderProvider({ children: null });
    while (effects.length) effects.shift()!();
    return scope;
  };
  render();
  return {
    render,
    calls,
    get state() {
      return app;
    },
    get holds() {
      return holds;
    },
    flush: (callback: () => Promise<ActionResult>) => {
      flushing = callback;
    },
    denyBackground: () => {
      nativeAvailable = false;
    },
    denyForeground: () => {
      foregroundGranted = false;
    },
    failCleanup: () => {
      clearFails = true;
    },
    appState: (next: string) => {
      appState.currentState = next;
      for (const listener of appListeners) listener(next);
    },
    logout: () => {
      backendClient = {};
      render();
    },
    unmount: () => {
      for (const slot of slots) slot.cleanup?.();
    },
  };
}

test('native finish remains busy across a rejected durable write and retries exactly once after rerender', async () => {
  const h = harness();
  await tick();
  h.render();
  const write = deferred<ActionResult>();
  h.flush(() => write.promise);
  const finishing = h.render().finish();
  await tick();
  assert.equal(h.state.trips.length, 1);
  assert.equal(h.state.activeTrip, null);
  assert.equal(h.render().activeTrip?.id, 'trip');
  assert.equal(h.render().isBusy(), true);
  assert.equal(h.holds, 1);
  write.resolve({ ok: false, error: 'fixture disk full' });
  assert.equal((await finishing).ok, false);
  h.render();
  assert.equal(h.render().activeTrip?.id, 'trip');
  assert.equal(h.calls.addTrip, 1);
  h.flush(async () => ({ ok: true }));
  assert.equal((await h.render().finish()).ok, true);
  assert.equal(h.calls.addTrip, 1);
  assert.equal(h.state.vehicles[0].odometerKm, 1002);
  assert.equal(h.state.trips.length, 1);
  assert.equal(h.render().activeTrip, null);
  assert.equal(h.holds, 0);
  assert.equal(h.render().isBusy(), false);
  h.unmount();
});

test('a durable finished trip remains success if redundant journal cleanup fails', async () => {
  const h = harness();
  await tick();
  h.render();
  h.failCleanup();
  assert.equal((await h.render().finish()).ok, true);
  assert.equal(h.calls.addTrip, 1);
  assert.equal(h.state.vehicles[0].odometerKm, 1002);
  assert.equal(h.holds, 0);
  h.unmount();
});

test('native cancel keeps recoverable state and reports rejection until its durable retry succeeds', async () => {
  const h = harness();
  await tick();
  h.render();
  h.flush(async () => ({ ok: false, error: 'fixture disk full' }));
  await assert.rejects(h.render().cancel());
  h.render();
  assert.equal(h.render().activeTrip?.id, 'trip');
  assert.equal(h.render().isBusy(), true);
  assert.equal(h.holds, 1);
  assert.equal(h.state.trips.length, 0);
  assert.equal(h.state.vehicles[0].odometerKm, 1000);
  h.flush(async () => ({ ok: true }));
  await h.render().cancel();
  h.render();
  assert.equal(h.render().activeTrip, null);
  assert.equal(h.holds, 0);
  assert.equal(h.calls.cancel, 1);
  h.unmount();
});

test('idle mount reconciles orphan native task but never starts GPS', async () => {
  const h = harness(initial(false));
  await tick();
  h.render();
  assert.equal(h.calls.idle, 1);
  assert.equal(h.calls.begin, 0);
  assert.equal(h.calls.foregroundWatch, 0);
  h.unmount();
});

test('explicit native start uses one background stream and foreground return does not restart it', async () => {
  const h = harness(initial(false));
  await tick();
  h.render();
  assert.equal((await h.render().start('car')).ok, true);
  h.render();
  assert.equal(h.render().backgroundActive, true);
  assert.equal(h.calls.begin, 1);
  assert.equal(h.calls.foregroundWatch, 0);
  h.appState('background');
  await tick();
  h.render();
  assert.equal(h.render().status, 'recording');
  h.appState('active');
  await tick();
  h.render();
  assert.equal(h.calls.begin, 1);
  h.logout();
  await tick();
  h.render();
  assert.equal(h.render().backgroundActive, false);
  assert.equal(h.render().status, 'paused');
  h.unmount();
});

test('denied background permission falls back honestly and pauses when leaving the app', async () => {
  const h = harness(initial(false));
  await tick();
  h.denyBackground();
  assert.equal((await h.render().start('car')).ok, true);
  h.render();
  assert.equal(h.render().backgroundActive, false);
  assert.equal(h.render().backgroundNotice, 'foreground fallback');
  assert.equal(h.calls.begin, 0);
  assert.equal(h.calls.foregroundWatch, 1);
  h.appState('background');
  await tick();
  h.render();
  assert.equal(h.render().status, 'paused');
  assert.equal(h.calls.foregroundRemove, 1);
  h.unmount();
});

test('denied foreground permission never starts native or foreground GPS', async () => {
  const h = harness(initial(false));
  await tick();
  h.denyForeground();
  assert.equal((await h.render().start('car')).ok, false);
  assert.equal(h.calls.begin, 0);
  assert.equal(h.calls.foregroundWatch, 0);
  assert.equal(h.calls.backgroundPrepare, 0);
  assert.equal(h.state.activeTrip, null);
  h.unmount();
});

test('cold-start cancelled journal remains retryable when the garage write fails after discard', async () => {
  const h = harness(initial(), 'cancelled');
  h.flush(async () => ({ ok: false, error: 'fixture disk full' }));
  await tick();
  h.render();
  assert.equal(h.state.activeTrip, null);
  assert.equal(h.render().activeTrip?.id, 'trip');
  assert.equal(h.render().status, 'paused');
  assert.equal(h.render().isBusy(), true);
  assert.equal(h.holds, 1);
  assert.equal((await h.render().resume()).ok, false);
  h.flush(async () => ({ ok: true }));
  await h.render().cancel();
  h.render();
  assert.equal(h.render().activeTrip, null);
  assert.equal(h.holds, 0);
  assert.equal(h.calls.begin, 0);
  assert.equal(h.calls.cancel, 0);
  assert.equal(h.state.trips.length, 0);
  assert.equal(h.state.vehicles[0].odometerKm, 1000);
  h.unmount();
});
