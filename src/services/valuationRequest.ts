import { BackendClient, BackendError } from './backend';

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// Older ECS releases accept age_years but reject the newer, redundant model_year field.
// Retry only a validation rejection, never a timeout or a potentially completed paid call.
export async function requestWithValuation(
  client: BackendClient,
  path: '/valuation/simulations' | '/assistant/query',
  body: unknown,
): Promise<unknown> {
  const send = (payload: unknown) =>
    client.request<unknown>(path, { method: 'POST', body: payload, timeoutMs: 130_000 });
  try {
    return await send(body);
  } catch (error) {
    if (
      !(error instanceof BackendError) ||
      error.status !== 422 ||
      error.code !== 'invalid_request'
    )
      throw error;
    const analysis = object(body) && path === '/assistant/query' ? body.analysis : body;
    if (!object(analysis) || !object(analysis.vehicle)) throw error;
    if (analysis.holding_criteria !== undefined) {
      // Never silently discard a customer's price, budget or minimum holding constraints.
      throw new BackendError(
        '보유 조건을 적용하지 못했어요. 입력을 확인해 주세요. 연결된 서버가 보유 조건을 지원하지 않는 경우, 조건을 비워 기본 가격 분석을 이용할 수 있어요.',
        422,
        'holding_criteria_not_accepted',
      );
    }
    const { model_year: modelYear, ...vehicle } = analysis.vehicle;
    if (
      !Number.isInteger(modelYear) ||
      typeof modelYear !== 'number' ||
      modelYear < 1970 ||
      !Number.isFinite(vehicle.age_years) ||
      typeof vehicle.age_years !== 'number' ||
      vehicle.age_years < 0 ||
      vehicle.age_years !== new Date().getFullYear() - modelYear
    )
      throw error;
    const legacy = { ...analysis, vehicle };
    return send(
      path === '/assistant/query' && object(body) ? { ...body, analysis: legacy } : legacy,
    );
  }
}
