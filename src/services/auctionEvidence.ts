import { BackendClient, BackendError } from './backend';
import type { AuctionAnalysisInput } from './auctionCache';

export interface AuctionCase {
  source_ref: string;
  event_date: string;
  make: string;
  model: string;
  model_year: number;
  odometer_km: number;
  fuel: string;
  auction_award_krw: number;
}
export interface AuctionEvidence {
  schema_version: 'auction-evidence-v1';
  status: 'matched' | 'no_match' | 'needs_vehicle_details';
  method: 'structured-filter-retrieval';
  price_kind: 'auction_award';
  data_version: string;
  data_as_of: string;
  source_from: string;
  total_records: number;
  source_url: string;
  filters: {
    make: string;
    model: string;
    model_year: number;
    fuel: string | null;
    year_min: number;
    year_max: number;
    mileage_min: number;
    mileage_max: number;
    from_date: string;
    through_date: string;
  };
  same_model_archive_count: number;
  matched_count: number;
  displayed_count: number;
  cases: AuctionCase[];
  summary: { count: number; median_krw: number; min_krw: number; max_krw: number } | null;
  monthly: { month: string; count: number; median_krw: number }[];
  costs: { months: number; assumed_upkeep_krw: number; odometer_km: number }[];
  warnings: string[];
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const num = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const count = (value: unknown): value is number => num(value) && Number.isSafeInteger(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 100;
const day = (value: unknown): value is string => {
  if (!text(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
export function isAuctionEvidence(value: unknown): value is AuctionEvidence {
  if (
    !object(value) ||
    value.schema_version !== 'auction-evidence-v1' ||
    !['matched', 'no_match', 'needs_vehicle_details'].includes(String(value.status)) ||
    value.method !== 'structured-filter-retrieval' ||
    value.price_kind !== 'auction_award' ||
    typeof value.data_version !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.data_version) ||
    !day(value.data_as_of) ||
    !day(value.source_from) ||
    value.source_from > value.data_as_of ||
    value.source_url !== 'https://www.data.go.kr/data/15157252/openapi.do' ||
    !count(value.total_records) ||
    !count(value.same_model_archive_count) ||
    !count(value.matched_count) ||
    !count(value.displayed_count) ||
    !Array.isArray(value.cases) ||
    value.cases.length > 60 ||
    value.cases.length !== value.displayed_count ||
    value.displayed_count > value.matched_count ||
    value.matched_count > value.same_model_archive_count ||
    value.same_model_archive_count > value.total_records ||
    (value.status === 'matched') !== value.matched_count > 0 ||
    !object(value.filters) ||
    !Array.isArray(value.monthly) ||
    value.monthly.length > 37 ||
    !Array.isArray(value.costs) ||
    value.costs.length > 25 ||
    !Array.isArray(value.warnings) ||
    value.warnings.length > 20 ||
    !value.warnings.every((item) => typeof item === 'string' && item.length <= 500)
  )
    return false;
  const f = value.filters;
  if (
    !text(f.make) ||
    !text(f.model) ||
    !count(f.model_year) ||
    !(f.fuel === null || text(f.fuel)) ||
    !count(f.year_min) ||
    !count(f.year_max) ||
    f.year_min > f.year_max ||
    !num(f.mileage_min) ||
    !num(f.mileage_max) ||
    f.mileage_min > f.mileage_max ||
    !day(f.from_date) ||
    !day(f.through_date) ||
    f.from_date > f.through_date
  )
    return false;
  const ids = new Set<string>();
  const { from_date, through_date, year_min, year_max, mileage_min, mileage_max } = f;
  if (
    !value.cases.every((row) => {
      if (
        !object(row) ||
        typeof row.source_ref !== 'string' ||
        !/^[a-f0-9]{24}$/.test(row.source_ref) ||
        ids.has(row.source_ref) ||
        !day(row.event_date) ||
        row.event_date < from_date ||
        row.event_date > through_date ||
        !text(row.make) ||
        !text(row.model) ||
        !text(row.fuel) ||
        !count(row.model_year) ||
        row.model_year < year_min ||
        row.model_year > year_max ||
        !num(row.odometer_km) ||
        row.odometer_km < mileage_min ||
        row.odometer_km > mileage_max ||
        !count(row.auction_award_krw) ||
        row.auction_award_krw === 0
      )
        return false;
      ids.add(row.source_ref);
      return true;
    })
  )
    return false;
  const summary = value.summary;
  if (
    value.matched_count < 3
      ? summary !== null
      : !object(summary) ||
        summary.count !== value.matched_count ||
        !count(summary.min_krw) ||
        !count(summary.median_krw) ||
        !count(summary.max_krw) ||
        summary.min_krw > summary.median_krw ||
        summary.median_krw > summary.max_krw
  )
    return false;
  return (
    value.monthly.every(
      (row) =>
        object(row) &&
        typeof row.month === 'string' &&
        /^\d{4}-\d{2}$/.test(row.month) &&
        count(row.count) &&
        row.count >= 3 &&
        count(row.median_krw),
    ) &&
    value.costs.every(
      (row) =>
        object(row) &&
        count(row.months) &&
        row.months <= 24 &&
        count(row.assumed_upkeep_krw) &&
        num(row.odometer_km),
    )
  );
}

export function evidenceInput(input: AuctionAnalysisInput): AuctionAnalysisInput {
  return {
    vehicle: input.vehicle,
    monthly_km: input.monthly_km,
    monthly_upkeep_krw: input.monthly_upkeep_krw,
    months: input.months,
  };
}
export async function requestAuctionEvidence(client: BackendClient, input: AuctionAnalysisInput) {
  const response = await client.request<unknown>('/auction/evidence', {
    method: 'POST',
    body: evidenceInput(input),
  });
  if (!object(response) || response.ok !== true || !isAuctionEvidence(response.evidence))
    throw new BackendError('실제 낙찰 자료의 형식을 확인하지 못했어요.', 502, 'invalid_response');
  return response.evidence;
}
