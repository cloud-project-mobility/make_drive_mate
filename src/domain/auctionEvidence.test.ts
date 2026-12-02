import assert from 'node:assert/strict';
import test from 'node:test';
import { isAuctionEvidence } from '../services/auctionEvidence';

export function evidenceFixture() {
  return {
    schema_version: 'auction-evidence-v1',
    status: 'matched',
    method: 'structured-filter-retrieval',
    price_kind: 'auction_award',
    data_version: 'a'.repeat(64),
    data_as_of: '2026-12-02',
    source_from: '2010-01-04',
    total_records: 100,
    source_url: 'https://www.data.go.kr/data/15157252/openapi.do',
    filters: {
      make: '기아',
      model: 'K5',
      model_year: 2024,
      fuel: '하이브리드',
      year_min: 2022,
      year_max: 2026,
      mileage_min: 0,
      mileage_max: 42000,
      from_date: '2023-12-04',
      through_date: '2026-12-02',
    },
    same_model_archive_count: 10,
    matched_count: 1,
    displayed_count: 1,
    cases: [
      {
        source_ref: 'a'.repeat(24),
        event_date: '2026-11-20',
        make: '기아',
        model: 'K5',
        model_year: 2024,
        odometer_km: 12000,
        fuel: '하이브리드',
        auction_award_krw: 8200000,
      },
    ],
    summary: null,
    monthly: [],
    costs: [{ months: 6, assumed_upkeep_krw: 900000, odometer_km: 18000 }],
    warnings: ['합성 UI 검증 자료이며 실제 낙찰 내역이 아닙니다.'],
  };
}
test('auction graph rejects prices without dated source cases and inconsistent counts', () => {
  assert.equal(isAuctionEvidence(evidenceFixture()), true);
  for (const change of [
    { displayed_count: 2 },
    { matched_count: 0 },
    { status: 'no_match' },
    { source_url: 'https://untrusted.example.test' },
    { cases: [{ ...evidenceFixture().cases[0], auction_award_krw: Infinity }] },
    { cases: [{ ...evidenceFixture().cases[0], event_date: '2027-01-01' }] },
    { cases: [{ ...evidenceFixture().cases[0], model_year: 2010 }] },
    { cases: [{ ...evidenceFixture().cases[0], odometer_km: 90000 }] },
    { summary: { count: 1, min_krw: 1, median_krw: 1, max_krw: 1 } },
  ])
    assert.equal(isAuctionEvidence({ ...evidenceFixture(), ...change }), false);
});
