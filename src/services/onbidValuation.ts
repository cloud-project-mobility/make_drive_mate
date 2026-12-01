import { BackendClient, BackendError } from './backend';
import { requestWithValuation } from './valuationRequest';

const templateFallbackReasons = new Set([
  'llm_disabled',
  'llm_not_configured',
  'paid_budget_exceeded',
  'paid_budget_unconfigured',
  'paid_rate_limited',
]);

export function isTemplateFallback(reason: unknown): boolean {
  return typeof reason === 'string' && templateFallbackReasons.has(reason);
}

export function priceFallbackReason(error: unknown): string | null {
  if (!(error instanceof BackendError)) return null;
  if (error.code === 'rate_limited' && error.scope === 'paid_api') return 'paid_rate_limited';
  return isTemplateFallback(error.code) ? error.code : null;
}

export interface HoldingCriteria {
  minimum_hold_months?: number;
  target_sale_krw?: number;
  holding_budget_krw?: number;
}
export type HoldingStatus = 'eligible' | 'conditional' | 'deferred' | 'unmet' | 'non_monotonic';
export interface AuctionScenario {
  months: number;
  status: 'conditional_scenario' | 'deferred';
  age_years?: number;
  odometer_km?: number;
  assumed_upkeep_krw?: number;
  depreciation_krw?: number;
  defer_reasons?: string[];
  holding?: {
    status: HoldingStatus;
    minimum_hold_met: boolean;
    target_sale_met?: boolean;
    holding_budget_met?: boolean;
    low_price_conditions_met?: boolean;
  };
  prediction_krw?: number;
  interval_low_krw?: number;
  interval_high_krw?: number;
  assumed_combined_cost_krw?: number;
}
export interface AuctionComparable {
  evidence_id: string;
  source_ref?: string;
  event_date: string;
  model: string;
  age_years: number;
  odometer_km: number;
  auction_award_krw: number;
  selection: 'same_model_nearest_age_and_mileage_training_only';
}
export interface AuctionResult {
  ok: true;
  evidence: {
    status: 'deferred' | 'supported_exploratory';
    price_kind: 'auction_award';
    llm_status?: string;
    data_as_of?: string;
    model_version?: string;
    data_version?: string;
    analysis_date?: string;
    holding_comparison?: {
      criteria: HoldingCriteria;
      status: 'eligible' | 'conditional' | 'deferred' | 'no_match';
      preference: 'longest_eligible_requested_horizon';
      months: number | null;
    };
    selected_model: string;
    training_same_model_count: number;
    test_mae_krw: number;
    test_interval_coverage_pct: number;
    defer_reasons: string[];
    limitations: string[];
    warnings: string[];
    scenarios: AuctionScenario[];
    comparable_cases?: AuctionComparable[];
    prediction_krw?: number;
    interval_low_krw?: number;
    interval_high_krw?: number;
  };
  explanation: {
    mode: string;
    text: string;
    fallback_reason?: string | null;
    price_generation_by_llm: false;
  };
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');
const integer = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value);
const nonnegative = (value: unknown): value is number => integer(value) && value >= 0;
const validDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
function validPrices(row: Record<string, unknown>) {
  const { prediction_krw: price, interval_low_krw: low, interval_high_krw: high } = row;
  if (row.status === 'deferred') return [low, price, high].every((v) => v === undefined);
  return (
    nonnegative(low) && nonnegative(price) && nonnegative(high) && low <= price && price <= high
  );
}
function validScenario(value: unknown): value is AuctionScenario {
  if (
    !object(value) ||
    !nonnegative(value.months) ||
    value.months > 24 ||
    !['conditional_scenario', 'deferred'].includes(String(value.status)) ||
    !validPrices(value)
  )
    return false;
  if (
    (value.age_years !== undefined && (!finite(value.age_years) || value.age_years < 0)) ||
    (value.odometer_km !== undefined && (!finite(value.odometer_km) || value.odometer_km < 0)) ||
    (value.defer_reasons !== undefined && !strings(value.defer_reasons))
  )
    return false;
  if (value.status === 'deferred') {
    if (
      ['assumed_upkeep_krw', 'depreciation_krw', 'assumed_combined_cost_krw'].some(
        (k) => value[k] !== undefined,
      )
    )
      return false;
  } else if (
    !integer(value.assumed_combined_cost_krw) ||
    (value.depreciation_krw !== undefined && !integer(value.depreciation_krw)) ||
    (value.assumed_upkeep_krw !== undefined && !nonnegative(value.assumed_upkeep_krw))
  )
    return false;
  const h = value.holding;
  if (h === undefined) return true;
  if (!object(h) || typeof h.minimum_hold_met !== 'boolean') return false;
  if (value.status === 'deferred') return h.status === 'deferred';
  return (
    ['eligible', 'conditional', 'unmet', 'non_monotonic'].includes(String(h.status)) &&
    ['target_sale_met', 'holding_budget_met', 'low_price_conditions_met'].every(
      (k) => typeof h[k] === 'boolean',
    )
  );
}
function validComparison(value: unknown, scenarios: AuctionScenario[], status: unknown) {
  if (value === undefined) return scenarios.every((s) => !s.holding);
  if (
    !object(value) ||
    value.preference !== 'longest_eligible_requested_horizon' ||
    !object(value.criteria) ||
    !Object.entries(value.criteria).every(
      ([key, v]) =>
        ['target_sale_krw', 'holding_budget_krw', 'minimum_hold_months'].includes(key) &&
        nonnegative(v) &&
        v <= (key === 'minimum_hold_months' ? 24 : 1_000_000_000),
    ) ||
    !scenarios.every((s) => s.holding)
  )
    return false;
  if (status === 'deferred') return value.status === 'deferred' && value.months === null;
  const considered = scenarios.filter((s) =>
    ['eligible', 'conditional'].includes(s.holding!.status),
  );
  if (!considered.length) return value.status === 'no_match' && value.months === null;
  const latest = considered.reduce((a, b) => (a.months > b.months ? a : b));
  return value.status === latest.holding!.status && value.months === latest.months;
}
export function isAuctionResult(value: unknown): value is AuctionResult {
  if (!object(value) || value.ok !== true || !object(value.evidence) || !object(value.explanation))
    return false;
  const evidence = value.evidence;
  return (
    ['deferred', 'supported_exploratory'].includes(String(evidence.status)) &&
    evidence.price_kind === 'auction_award' &&
    typeof evidence.selected_model === 'string' &&
    nonnegative(evidence.training_same_model_count) &&
    (evidence.data_as_of === undefined || validDate(evidence.data_as_of)) &&
    (evidence.analysis_date === undefined || validDate(evidence.analysis_date)) &&
    (evidence.model_version === undefined ||
      (typeof evidence.model_version === 'string' && evidence.model_version.length <= 180)) &&
    (evidence.data_version === undefined ||
      (typeof evidence.data_version === 'string' &&
        /^[a-f0-9]{64}$/.test(evidence.data_version))) &&
    finite(evidence.test_mae_krw) &&
    evidence.test_mae_krw >= 0 &&
    finite(evidence.test_interval_coverage_pct) &&
    evidence.test_interval_coverage_pct >= 0 &&
    evidence.test_interval_coverage_pct <= 100 &&
    strings(evidence.defer_reasons) &&
    strings(evidence.limitations) &&
    strings(evidence.warnings) &&
    (evidence.comparable_cases === undefined ||
      (Array.isArray(evidence.comparable_cases) &&
        evidence.comparable_cases.length <= 3 &&
        evidence.comparable_cases.every(
          (item) =>
            object(item) &&
            Object.keys(item).every((key) =>
              [
                'evidence_id',
                'event_date',
                'source_ref',
                'model',
                'age_years',
                'odometer_km',
                'auction_award_krw',
                'selection',
              ].includes(key),
            ) &&
            typeof item.evidence_id === 'string' &&
            validDate(item.event_date) &&
            (item.source_ref === undefined ||
              (typeof item.source_ref === 'string' && /^[a-f0-9]{16}$/.test(item.source_ref))) &&
            typeof item.model === 'string' &&
            item.model.length <= 100 &&
            ['age_years', 'odometer_km', 'auction_award_krw'].every(
              (key) => finite(item[key]) && item[key] >= 0,
            ) &&
            item.selection === 'same_model_nearest_age_and_mileage_training_only',
        ))) &&
    (evidence.llm_status === undefined || typeof evidence.llm_status === 'string') &&
    validPrices(evidence) &&
    Array.isArray(evidence.scenarios) &&
    evidence.scenarios.length <= 25 &&
    evidence.scenarios.every(validScenario) &&
    (evidence.status !== 'deferred' || evidence.scenarios.every((s) => s.status === 'deferred')) &&
    new Set(evidence.scenarios.map((s) => s.months)).size === evidence.scenarios.length &&
    validComparison(evidence.holding_comparison, evidence.scenarios, evidence.status) &&
    (value.explanation.fallback_reason == null ||
      typeof value.explanation.fallback_reason === 'string') &&
    typeof value.explanation.mode === 'string' &&
    typeof value.explanation.text === 'string' &&
    value.explanation.text.length <= 40_000 &&
    value.explanation.price_generation_by_llm === false
  );
}
async function fetchAuction(client: BackendClient, body: unknown): Promise<AuctionResult> {
  const value = await requestWithValuation(client, '/valuation/simulations', body);
  if (!isAuctionResult(value))
    throw new BackendError('공매 분석 응답 형식을 확인할 수 없어요.', 502, 'invalid_response');
  return value;
}

const inFlightAuctions = new WeakMap<BackendClient, Map<string, Promise<AuctionResult>>>();

export function requestAuction(client: BackendClient, body: unknown): Promise<AuctionResult> {
  // Only coalesce identical pending, model-only calls. Session changes create a new client.
  if (!object(body) || body.use_llm !== false) return fetchAuction(client, body);
  const key = JSON.stringify(body);
  const requests = inFlightAuctions.get(client) ?? new Map<string, Promise<AuctionResult>>();
  const pending = requests.get(key);
  if (pending) return pending;
  inFlightAuctions.set(client, requests);
  const result = fetchAuction(client, body).finally(() => requests.delete(key));
  requests.set(key, result);
  return result;
}
