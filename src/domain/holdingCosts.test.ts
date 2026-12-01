import assert from 'node:assert/strict';
import test from 'node:test';
import { compareHoldingCosts } from './holdingCosts';

test('manual holding comparison starts at zero and totals only the entered distance and upkeep', () => {
  assert.deepEqual(compareHoldingCosts({ monthlyKm: '1,020.125', upkeep: '12.3456' }), {
    ok: true,
    rows: [
      { months: 0, distanceKm: 0, costWon: 0 },
      { months: 6, distanceKm: 6120.75, costWon: 740736 },
      { months: 12, distanceKm: 12241.5, costWon: 1481472 },
    ],
  });
  assert.deepEqual(compareHoldingCosts({ monthlyKm: '0', upkeep: '0.0000' }), {
    ok: true,
    rows: [0, 6, 12].map((months) => ({ months, distanceKm: 0, costWon: 0 })),
  });
  assert.equal(compareHoldingCosts({ monthlyKm: '100,000.0000', upkeep: '10,000.00000' }).ok, true);
});

test('blank fields, malformed numbers, unsupported precision and out-of-range values require correction', () => {
  for (const inputs of [
    { monthlyKm: '', upkeep: '  ' },
    { monthlyKm: '1,50', upkeep: '-1' },
    { monthlyKm: '1e2', upkeep: 'Infinity' },
    { monthlyKm: '0.00001', upkeep: '0.00001' },
    { monthlyKm: '100,001', upkeep: '10,001' },
  ]) {
    const result = compareHoldingCosts(inputs);
    assert.ok(!result.ok);
    assert.ok(result.errors.monthlyKm);
    assert.ok(result.errors.upkeep);
  }
});
