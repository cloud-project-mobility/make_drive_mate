import assert from 'node:assert/strict';
import test from 'node:test';
import { BackendClient, BackendError } from '../services/backend';
import { requestWithValuation } from '../services/valuationRequest';
import { queryAssistant } from '../services/aiConsultation';
import { consultationContext } from './aiConsultation';
import { createInitialState } from './state';

test('a legacy validation rejection can return ordinary consultation without claiming a vehicle citation', async () => {
  const requests: Record<string, unknown>[] = [];
  const answer = {
    ok: true,
    api_version: 'assistant-v1',
    status: 'answered',
    answer: '정비 기록을 확인하세요.',
    facts: [],
    provider: {},
    valuation: null,
    price_generation_by_llm: false,
  };
  const client = new BackendClient('http://localhost', 'test', async (_url, options) => {
    const body = JSON.parse(options!.body as string);
    requests.push(body);
    return body.vehicle_identity
      ? new Response(JSON.stringify({ error: { code: 'invalid_request' } }), { status: 422 })
      : new Response(JSON.stringify(answer), { status: 200 });
  });
  const question = {
    question: '정비 기록을 알려줘',
    context: consultationContext(createInitialState()),
  };
  const identity = { make: '현대', model: '아반떼', model_year: 2023, fuel: null };
  assert.deepEqual(
    await queryAssistant(client, { ...question, vehicle_identity: identity }),
    answer,
  );
  assert.deepEqual(requests, [{ ...question, vehicle_identity: identity }, question]);
});

const analysis = {
  vehicle: {
    model: '아반떼',
    model_year: new Date().getFullYear() - 3,
    age_years: 3,
    odometer_km: 48250,
  },
  months: [0, 6, 12],
  monthly_km: 1000,
  monthly_upkeep_krw: 150000,
};
const rejection = new BackendError('입력 형식과 범위를 확인해 주세요.', 422, 'invalid_request');

test('legacy price and assistant endpoints preserve input while omitting only redundant model year', async () => {
  for (const path of ['/valuation/simulations', '/assistant/query'] as const) {
    const bodies: unknown[] = [];
    const client = new BackendClient('http://localhost', 'test', async (_url, options) => {
      bodies.push(JSON.parse(options!.body as string));
      return new Response(
        JSON.stringify(bodies.length === 1 ? { error: { code: 'invalid_request' } } : { ok: true }),
        { status: bodies.length === 1 ? 422 : 200 },
      );
    });
    const body =
      path === '/assistant/query'
        ? { question: '가격을 알려줘', analysis }
        : { ...analysis, use_llm: false };
    assert.deepEqual(await requestWithValuation(client, path, body), { ok: true });
    const expected = structuredClone(body);
    const value = 'analysis' in expected ? expected.analysis : expected;
    assert.ok(value);
    Reflect.deleteProperty(value.vehicle, 'model_year');
    assert.deepEqual(bodies, [body, expected]);
    assert.ok('model_year' in analysis.vehicle);
  }
});

test('compatibility never drops holding criteria, retries network failures, or retries indefinitely', async () => {
  for (const [body, error, callsExpected, code] of [
    [
      { ...analysis, holding_criteria: { minimum_hold_months: 12 } },
      rejection,
      1,
      'holding_criteria_not_accepted',
    ],
    [analysis, new BackendError('offline'), 1, 'network_error'],
    [analysis, new BackendError('limit', 429, 'rate_limited'), 1, 'rate_limited'],
    [analysis, rejection, 2, 'invalid_request'],
    [
      { ...analysis, vehicle: { ...analysis.vehicle, age_years: 4 } },
      rejection,
      1,
      'invalid_request',
    ],
  ] as const) {
    let calls = 0;
    const client = {
      request: async () => {
        calls++;
        throw error;
      },
    } as unknown as BackendClient;
    await assert.rejects(
      requestWithValuation(client, '/valuation/simulations', body),
      (value: unknown) => value instanceof BackendError && value.code === code,
    );
    assert.equal(calls, callsExpected);
  }
});
