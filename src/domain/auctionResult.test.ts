import assert from 'node:assert/strict';
import test from 'node:test';
import { isCurrentAuctionRevision, reserveAuctionRevision } from '../services/auctionCache';
import { BackendClient, BackendError } from '../services/backend';
import { isAuctionResult, priceFallbackReason, requestAuction } from '../services/onbidValuation';
import { auctionInputFromDraft, createAuctionDraft } from './aiConsultation';

test('only an explicitly paid quota permits a model-only retry after a rate limit', () => {
  assert.equal(priceFallbackReason(new BackendError('limit', 429, 'rate_limited')), null);
  assert.equal(
    priceFallbackReason(new BackendError('limit', 429, 'rate_limited', 'paid_api')),
    'paid_rate_limited',
  );
});

const scenario = {
  months: 6,
  status: 'conditional_scenario',
  prediction_krw: 100,
  interval_low_krw: 70,
  interval_high_krw: 130,
  assumed_combined_cost_krw: 0,
};
const evidence = {
  status: 'supported_exploratory',
  price_kind: 'auction_award',
  selected_model: 'test',
  training_same_model_count: 5,
  test_mae_krw: 30.5,
  test_interval_coverage_pct: 80,
  defer_reasons: [],
  limitations: [],
  warnings: [],
  scenarios: [scenario],
  prediction_krw: 100,
  interval_low_krw: 70,
  interval_high_krw: 130,
};
const response = {
  ok: true,
  explanation: { mode: 'template', text: '합성 검증', price_generation_by_llm: false },
  evidence,
};

test('legacy model response, integer won, intervals, statuses and unique horizons', () => {
  assert.ok(isAuctionResult(response));
  for (const invalid of [
    { ...scenario, months: 25 },
    { ...scenario, months: 0.5 },
    { ...scenario, status: 'other' },
    { ...scenario, status: 'deferred' },
    { ...scenario, interval_low_krw: 110 },
    { ...scenario, prediction_krw: 2.5 },
  ]) {
    assert.equal(
      isAuctionResult({ ...response, evidence: { ...evidence, scenarios: [invalid] } }),
      false,
    );
  }
  assert.equal(
    isAuctionResult({ ...response, evidence: { ...evidence, scenarios: [scenario, scenario] } }),
    false,
  );
  assert.equal(
    isAuctionResult({ ...response, evidence: { ...evidence, data_as_of: '2026-02-30' } }),
    false,
  );
});

test('draft converts won inputs once and leaves empty optional constraints absent', () => {
  const draft = {
    ...createAuctionDraft(),
    model: 'K5',
    year: '2020',
    mileage: '20000',
    upkeep: '2.5',
  };
  assert.equal(auctionInputFromDraft(draft).holding_criteria, undefined);
  const result = auctionInputFromDraft({
    ...draft,
    minimumHold: '6',
    holdingBudget: '0',
    targetSale: '123.45',
  });
  assert.deepEqual(result.holding_criteria, {
    minimum_hold_months: 6,
    holding_budget_krw: 0,
    target_sale_krw: 1_234_500,
  });
  assert.equal(result.monthly_upkeep_krw, 25000);
  assert.throws(() => auctionInputFromDraft({ ...draft, minimumHold: '0.5' }));
});

test('a later request or form edit supersedes a result only in the originating session', () => {
  const first = new BackendClient('http://localhost');
  const second = new BackendClient('http://localhost');
  const initial = reserveAuctionRevision(first, 'vehicle-a');
  const otherSession = reserveAuctionRevision(second, 'vehicle-a');
  const edited = reserveAuctionRevision(first, 'vehicle-a');
  assert.equal(isCurrentAuctionRevision(first, 'vehicle-a', initial), false);
  assert.equal(isCurrentAuctionRevision(second, 'vehicle-a', otherSession), true);
  assert.equal(isCurrentAuctionRevision(first, 'vehicle-a', edited), true);
  reserveAuctionRevision(first, 'vehicle-b');
  assert.equal(isCurrentAuctionRevision(first, 'vehicle-a', edited), false);
});

test('only identical unpaid pending requests share a response within the same client', async () => {
  let calls = 0;
  const client = () =>
    ({
      request: async () => {
        calls++;
        return response;
      },
    }) as unknown as BackendClient;
  const first = client();
  const a = { use_llm: false, vehicle: { model: 'K5' }, months: [0, 6] };
  const b = { ...a, months: [0, 12] };
  await Promise.all([
    requestAuction(first, a),
    requestAuction(first, { ...a }),
    requestAuction(first, b),
    requestAuction(client(), a),
    requestAuction(first, { ...a, use_llm: true }),
    requestAuction(first, { ...a, use_llm: true }),
  ]);
  assert.equal(calls, 5);
  await requestAuction(first, a);
  assert.equal(calls, 6);
  let attempts = 0;
  const retry = {
    request: async () => (++attempts === 1 ? Promise.reject(new Error('offline')) : response),
  } as unknown as BackendClient;
  await assert.rejects(requestAuction(retry, a));
  assert.ok(await requestAuction(retry, a));
});
