import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoState, parseStoredState } from './state';
import { localSnapshot, nextLocalGarage, readLocalSnapshot } from '../services/deviceGarage';

test('account changes hide the previous selection and keep its exact offline snapshot for return', async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: async (k: string) => values.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      values.set(k, v);
    },
  };
  const first = createDemoState();
  const a = JSON.stringify(['https://server.com', 'a']);
  const b = JSON.stringify(['https://server.com', 'b']);
  const legacy = JSON.stringify(first);
  assert.equal(readLocalSnapshot(legacy).scope, null);
  const raw = localSnapshot(legacy, a);
  const active = readLocalSnapshot(raw);
  assert.equal(active.scope, a);
  assert.ok(active.parsed.ok && !Object.hasOwn(active.parsed.state, '_deviceGarage'));
  assert.equal(parseStoredState(raw).ok, false);
  const second = await nextLocalGarage({ scope: a, state: first }, b, storage);
  assert.deepEqual(second.vehicles, []);
  assert.equal(second.selectedVehicleId, null);
  assert.deepEqual(await nextLocalGarage({ scope: b, state: second }, a, storage), first);
  const recording = {
    ...first,
    activeTrip: {
      id: 'active',
      vehicleId: first.vehicles[0].id,
      startedAt: new Date().toISOString(),
      distanceKm: 0,
      durationSeconds: 0,
    },
  };
  await assert.rejects(nextLocalGarage({ scope: a, state: recording }, b, storage), /진행 중/);
});
