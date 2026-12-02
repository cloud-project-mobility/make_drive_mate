import { isVehicle } from '../domain/state';
import type { Powertrain, Vehicle } from '../domain/types';
import { BackendClient, BackendError } from './backend';
import { copyVehicle } from './vehicleCatalog';

type HyundaiMode = 'owner' | 'sample' | 'mock';
export interface HyundaiOwnerVehicle {
  id: string;
  name: string;
  model: string;
  powertrain?: Powertrain | null;
}
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v);
const invalid = () =>
  new BackendError('현대 연동 응답을 확인할 수 없어요.', 502, 'invalid_response');

export async function hyundaiRegistrationMode(client: BackendClient): Promise<HyundaiMode> {
  const result = await client.request<unknown>('/vehicles/hyundai-registration');
  if (
    !object(result) ||
    (result.mode !== 'owner' && result.mode !== 'sample' && result.mode !== 'mock')
  )
    throw invalid();
  return result.mode;
}

export async function hyundaiOwnerAuthorization(client: BackendClient): Promise<string> {
  const result = await client.request<unknown>('/integrations/hyundai/authorize', {
    method: 'POST',
  });
  if (!object(result) || typeof result.authorization_url !== 'string') throw invalid();
  let url: URL;
  try {
    url = new URL(result.authorization_url);
  } catch {
    throw invalid();
  }
  if (
    url.origin !== 'https://prd.kr-ccapi.hyundai.com' ||
    url.pathname !== '/api/v1/user/oauth2/authorize' ||
    url.searchParams.get('response_type') !== 'code' ||
    !url.searchParams.get('client_id') ||
    !url.searchParams.get('redirect_uri') ||
    !url.searchParams.get('state') ||
    url.username ||
    url.password ||
    url.hash
  )
    throw invalid();
  return url.toString();
}

export async function listHyundaiOwnerVehicles(
  client: BackendClient,
): Promise<HyundaiOwnerVehicle[]> {
  const result = await client.request<unknown>('/integrations/hyundai/vehicles');
  if (!object(result) || !Array.isArray(result.vehicles) || result.vehicles.length > 100)
    throw invalid();
  const ids = new Set<string>();
  return result.vehicles.map((v: unknown) => {
    if (
      !object(v) ||
      !validId(v.id) ||
      ids.has(v.id) ||
      typeof v.name !== 'string' ||
      !v.name.trim() ||
      v.name.length > 100 ||
      typeof v.model !== 'string' ||
      !v.model.trim() ||
      v.model.length > 100 ||
      (v.powertrain != null &&
        v.powertrain !== 'ICE' &&
        v.powertrain !== 'HYB' &&
        v.powertrain !== 'EV')
    )
      throw invalid();
    ids.add(v.id);
    return { id: v.id, name: v.name, model: v.model, powertrain: v.powertrain };
  });
}

export async function confirmHyundaiOwner(client: BackendClient, code: string): Promise<void> {
  if (!/^\d{8}$/.test(code)) throw new Error('확인 코드 8자리를 입력해 주세요.');
  await client.request('/integrations/hyundai/confirm', { method: 'POST', body: { code } });
}

export async function importHyundaiOwnerVehicle(
  client: BackendClient,
  id: string,
): Promise<Vehicle> {
  if (!validId(id)) throw invalid();
  const result = await client.request<unknown>(
    `/integrations/hyundai/vehicles/${encodeURIComponent(id)}/import`,
    { method: 'POST' },
  );
  if (!object(result) || !isVehicle(result.vehicle) || !validId(result.vehicle.id)) throw invalid();
  return copyVehicle(result.vehicle);
}
