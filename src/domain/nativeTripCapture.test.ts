import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';
import * as journalModule from '../services/backgroundTripJournal';
import { GARAGE_KEY, localSnapshot } from '../services/deviceGarage';
import { createInitialState } from './state';
import type { ActiveTrip } from './types';

const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness() {
  let now = Date.parse('2026-12-02T00:00:00Z');
  const scope = 'native-account';
  const trip: ActiveTrip = {
    id: 'native-trip',
    vehicleId: 'car',
    startedAt: new Date(now).toISOString(),
    distanceKm: 0,
    durationSeconds: 0,
  };
  const state = {
    ...createInitialState(),
    onboarded: true,
    vehicles: [
      {
        id: 'car',
        name: 'Fixture',
        model: 'Fixture',
        powertrain: 'ICE' as const,
        odometerKm: 1000,
        createdAt: trip.startedAt,
      },
    ],
    selectedVehicleId: 'car',
    activeTrip: trip,
  };
  const items = new Map([[GARAGE_KEY, localSnapshot(JSON.stringify(state), scope)]]);
  const storage = {
    async getItem(key: string) {
      return items.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      items.set(key, value);
    },
    async removeItem(key: string) {
      items.delete(key);
    },
  };
  let available = true,
    backgroundGranted = true,
    notificationGranted = true,
    registered = false;
  let startWait = Promise.resolve();
  const calls = {
    defined: 0,
    starts: 0,
    stops: 0,
    backgroundPermission: 0,
    notificationPermission: 0,
  };
  let task!: (event: {
    data?: {
      locations: {
        coords: { latitude: number; longitude: number; accuracy: number };
        timestamp: number;
      }[];
    };
    error?: unknown;
  }) => Promise<void>;
  const location = {
    Accuracy: { High: 4 },
    ActivityType: { AutomotiveNavigation: 1 },
    async getBackgroundPermissionsAsync() {
      return { granted: backgroundGranted };
    },
    async requestBackgroundPermissionsAsync() {
      calls.backgroundPermission++;
      return { granted: backgroundGranted };
    },
    async hasStartedLocationUpdatesAsync() {
      return registered;
    },
    async startLocationUpdatesAsync(
      name: string,
      options: {
        foregroundService: { killServiceOnDestroy: boolean };
        showsBackgroundLocationIndicator: boolean;
      },
    ) {
      assert.equal(name, 'drivemate-user-started-trip-v1');
      assert.equal(options.foregroundService.killServiceOnDestroy, true);
      assert.equal(options.showsBackgroundLocationIndicator, true);
      calls.starts++;
      await startWait;
      registered = true;
    },
    async stopLocationUpdatesAsync() {
      calls.stops++;
      registered = false;
    },
  };
  const source = readFileSync(
    fileURLToPath(new URL('../services/nativeTripCapture.native.ts', import.meta.url)),
    'utf8',
  );
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} as typeof import('../services/nativeTripCapture.native') };
  const requireModule = (name: string): unknown => {
    if (name === '@react-native-async-storage/async-storage')
      return { __esModule: true, default: storage };
    if (name === 'expo-location') return location;
    if (name === 'expo-task-manager')
      return {
        isTaskDefined: () => false,
        defineTask: (_name: string, handler: typeof task) => {
          calls.defined++;
          task = handler;
        },
        isAvailableAsync: async () => available,
      };
    if (name === 'expo-notifications')
      return {
        AndroidImportance: { DEFAULT: 3 },
        setNotificationChannelAsync: async () => undefined,
        requestPermissionsAsync: async () => {
          calls.notificationPermission++;
          return { granted: notificationGranted };
        },
      };
    if (name === 'react-native') return { Platform: { OS: 'android' } };
    if (name === './backgroundTripJournal')
      return {
        ...journalModule,
        createBackgroundTripJournal: () =>
          journalModule.createBackgroundTripJournal(storage, () => now),
      };
    throw new Error('Unexpected native task dependency: ' + name);
  };
  new Function('require', 'module', 'exports', output)(requireModule, module, module.exports);
  return {
    capture: module.exports.nativeTripCapture,
    calls,
    trip,
    scope,
    items,
    task: (
      points: { latitude: number; longitude: number; accuracy: number; timestamp: number }[],
    ) =>
      task({
        data: { locations: points.map((point) => ({ coords: point, timestamp: point.timestamp })) },
      }),
    error: () => task({ error: { code: 'fixture_error' } }),
    now: (value: number) => {
      now = value;
    },
    get time() {
      return now;
    },
    stopOutsideProcess: () => {
      registered = false;
    },
    get registered() {
      return registered;
    },
    blockStart: (value: Promise<void>) => {
      startWait = value;
    },
    unavailable: () => {
      available = false;
    },
    denyBackground: () => {
      backgroundGranted = false;
    },
    denyNotification: () => {
      notificationGranted = false;
    },
    emptyGarage: () =>
      items.set(GARAGE_KEY, localSnapshot(JSON.stringify({ ...state, activeTrip: null }), scope)),
  };
}

test('native task registers at module evaluation and permission preparation never starts GPS', async () => {
  const h = harness();
  assert.equal(h.calls.defined, 1);
  assert.equal(h.calls.starts, 0);
  h.unavailable();
  assert.equal((await h.capture.prepare()).enabled, false);
  assert.equal(h.calls.backgroundPermission, 0);
  assert.equal(h.calls.starts, 0);
});

test('background denial is a foreground fallback while notification denial keeps truthful background capability', async () => {
  const denied = harness();
  denied.denyBackground();
  assert.equal((await denied.capture.prepare()).enabled, false);
  assert.equal(denied.calls.starts, 0);
  const notification = harness();
  notification.denyNotification();
  const prepared = await notification.capture.prepare();
  assert.equal(prepared.enabled, true);
  assert.match(prepared.notice!, /알림 표시 권한/);
  assert.equal(notification.calls.notificationPermission, 1);
});

test('pause while native start is pending cancels registration and rejects late batch updates', async () => {
  const h = harness(),
    gate = deferred();
  h.blockStart(gate.promise);
  const starting = h.capture.begin(h.scope, h.trip);
  await tick();
  assert.equal(h.calls.starts, 1);
  const paused = h.capture.pause({ scope: h.scope, tripId: h.trip.id });
  gate.resolve();
  await assert.rejects(starting);
  await paused;
  assert.equal(h.registered, false);
  const before = h.items.get(journalModule.BACKGROUND_TRIP_KEY);
  h.now(h.time + 2000);
  await h.task([{ latitude: 37, longitude: 127, accuracy: 5, timestamp: h.time }]);
  assert.equal(h.items.get(journalModule.BACKGROUND_TRIP_KEY), before);
});

test('headless batches persist once and task errors pause and stop only the recording task', async () => {
  const h = harness();
  await h.capture.begin(h.scope, h.trip);
  h.now(h.time + 1000);
  const first = { latitude: 37, longitude: 127, accuracy: 5, timestamp: h.time };
  h.now(h.time + 2000);
  const second = { ...first, latitude: 37.001, timestamp: h.time };
  await h.task([first, second]);
  await h.task([first, second]);
  const record = journalModule.parseBackgroundTrip(h.items.get(journalModule.BACKGROUND_TRIP_KEY)!);
  assert.ok(record.trip.distanceKm > 0.1 && record.trip.distanceKm < 0.12);
  assert.equal(record.accumulator.acceptedPoints, 2);
  await h.error();
  assert.equal(h.registered, false);
  assert.equal(
    journalModule.parseBackgroundTrip(h.items.get(journalModule.BACKGROUND_TRIP_KEY)!).phase,
    'paused',
  );
});

test('cold stopped-task restore freezes last durable duration and never starts GPS automatically', async () => {
  const h = harness();
  await h.capture.begin(h.scope, h.trip);
  h.now(h.time + 2000);
  await h.task([{ latitude: 37, longitude: 127, accuracy: 5, timestamp: h.time }]);
  const recorded = journalModule.parseBackgroundTrip(
    h.items.get(journalModule.BACKGROUND_TRIP_KEY)!,
  );
  h.stopOutsideProcess();
  h.now(h.time + 86400000);
  const restored = await h.capture.restore({ scope: h.scope, tripId: h.trip.id });
  assert.equal(restored!.phase, 'paused');
  assert.equal(restored!.trip.durationSeconds, recorded.trip.durationSeconds);
  assert.equal(h.calls.starts, 1);
});

test('idle reconciliation stops an orphan task even without receiving another GPS event', async () => {
  const h = harness();
  await h.capture.begin(h.scope, h.trip);
  h.emptyGarage();
  await h.capture.reconcileIdle(h.scope);
  assert.equal(h.registered, false);
  assert.equal(h.calls.starts, 1);
  assert.equal(h.calls.stops, 1);
});

test('corrupt recovery journal preserves evidence and stops native registration without another location', async () => {
  for (const restoreActive of [true, false]) {
    const h = harness();
    await h.capture.begin(h.scope, h.trip);
    h.items.set(journalModule.BACKGROUND_TRIP_KEY, '{corrupt');
    if (restoreActive)
      await assert.rejects(h.capture.restore({ scope: h.scope, tripId: h.trip.id }));
    else await assert.rejects(h.capture.reconcileIdle(h.scope));
    assert.equal(h.registered, false);
    assert.equal(h.calls.starts, 1);
    assert.equal(h.calls.stops, 1);
    assert.equal(h.items.get(journalModule.BACKGROUND_TRIP_KEY), '{corrupt');
  }
});
