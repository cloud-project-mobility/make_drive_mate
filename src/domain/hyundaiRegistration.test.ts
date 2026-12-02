import assert from 'node:assert/strict';
import test from 'node:test';
import { BackendClient } from '../services/backend';
import {
  confirmHyundaiOwner,
  hyundaiOwnerAuthorization,
  hyundaiRegistrationMode,
  listHyundaiOwnerVehicles,
} from '../services/hyundaiRegistration';

function client(payload: unknown) {
  return new BackendClient(
    'http://localhost:18085',
    'synthetic-token',
    async () => new Response(JSON.stringify(payload), { status: 200 }),
  );
}

test('Hyundai account mode requires an explicit server value', async () => {
  for (const mode of ['sample', 'owner'])
    assert.equal(await hyundaiRegistrationMode(client({ mode })), mode);
  await assert.rejects(hyundaiRegistrationMode(client({ mode: 'mock' })));
  await assert.rejects(hyundaiRegistrationMode(client({ mode: 'unknown' })));
});

test('Hyundai consent opens only the official authorization page', async () => {
  const valid =
    'https://prd.kr-ccapi.hyundai.com/api/v1/user/oauth2/authorize?response_type=code&state=synthetic&client_id=app&redirect_uri=https%3A%2F%2Fexample.test%2Fcallback';
  assert.equal(await hyundaiOwnerAuthorization(client({ authorization_url: valid })), valid);
  for (const url of [
    valid.replace('hyundai.com/', 'hyundai.com.example.test/'),
    valid.replace('authorize?', 'other?'),
    valid.replace('&state=synthetic', ''),
    valid.replace('https:', 'http:'),
  ]) {
    await assert.rejects(hyundaiOwnerAuthorization(client({ authorization_url: url })));
  }
});

test('owner list strips unrelated fields and retains unsupported powertrain as unavailable', async () => {
  const car = { id: 'vehicle-one', name: '내 차', model: '넥쏘', powertrain: null };
  assert.deepEqual(
    await listHyundaiOwnerVehicles(client({ vehicles: [{ ...car, unrelated: 'redact' }] })),
    [car],
  );
  await assert.rejects(listHyundaiOwnerVehicles(client({ vehicles: [car, car] })));
});

test('owner confirmation preserves leading zeros and only accepts eight digits', async () => {
  const requests: unknown[] = [];
  const backend = new BackendClient(
    'http://localhost:18085',
    'synthetic-token',
    async (url, init) => {
      requests.push([String(url), init?.method, JSON.parse(String(init?.body))]);
      return new Response(null, { status: 204 });
    },
  );
  for (const invalid of ['123', '3abcdefg', '123456789'])
    await assert.rejects(confirmHyundaiOwner(backend, invalid));
  await confirmHyundaiOwner(backend, '01234567');
  assert.deepEqual(requests, [
    ['http://localhost:18085/api/v1/integrations/hyundai/confirm', 'POST', { code: '01234567' }],
  ]);
});
