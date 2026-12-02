import { isVehicle } from '../domain/state';
import type { Powertrain, Vehicle } from '../domain/types';
import { BackendClient, BackendError } from './backend';
import { copyVehicle } from './vehicleCatalog';

export interface HyundaiSampleStatus {
  source: 'hyundai_sample';
  is_mock: true;
  is_sample: true;
  odometer_km: number;
  received_at: string;
  observed_at: string | null;
  provider_timestamp_raw?: string;
  vehicle_profile_source: 'user_selected_app_category';
  transport_verified?: boolean;
  model?: string;
  powertrain?: Powertrain;
}
export interface HyundaiSamplePreview {
  savedVehicle?: Vehicle;
  status: HyundaiSampleStatus;
}
export interface HyundaiSample extends HyundaiSamplePreview {
  vehicle: Vehicle;
}
export type HyundaiSampleIdentity = Pick<Vehicle, 'name'> &
  Partial<
    Pick<Vehicle, 'model' | 'catalogId' | 'manufacturer' | 'modelName' | 'modelYear' | 'fuel'>
  >;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 40 &&
    /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function parseStatus(status: unknown): HyundaiSampleStatus {
  if (
    !object(status) ||
    status.source !== 'hyundai_sample' ||
    status.is_mock !== true ||
    status.is_sample !== true ||
    status.vehicle_profile_source !== 'user_selected_app_category' ||
    typeof status.odometer_km !== 'number' ||
    !Number.isFinite(status.odometer_km) ||
    status.odometer_km < 0 ||
    status.odometer_km > 2_000_000 ||
    !instant(status.received_at) ||
    (status.observed_at !== null && !instant(status.observed_at)) ||
    (status.provider_timestamp_raw !== undefined &&
      (typeof status.provider_timestamp_raw !== 'string' ||
        !/^\d{14}$/.test(status.provider_timestamp_raw))) ||
    (status.transport_verified !== undefined && typeof status.transport_verified !== 'boolean') ||
    (status.model !== undefined &&
      (typeof status.model !== 'string' || status.model.length > 100)) ||
    (status.powertrain !== undefined && !['ICE', 'HYB', 'EV'].includes(String(status.powertrain)))
  )
    throw new BackendError('저장된 샘플 응답을 확인할 수 없어요.', 502, 'invalid_response');
  return {
    source: 'hyundai_sample',
    is_mock: true,
    is_sample: true,
    odometer_km: status.odometer_km,
    received_at: status.received_at,
    observed_at: status.observed_at,
    ...(status.provider_timestamp_raw === undefined
      ? {}
      : { provider_timestamp_raw: status.provider_timestamp_raw }),
    vehicle_profile_source: 'user_selected_app_category',
    ...(status.transport_verified === undefined
      ? {}
      : { transport_verified: status.transport_verified }),
    ...(status.model === undefined ? {} : { model: status.model }),
    ...(status.powertrain === undefined ? {} : { powertrain: status.powertrain as Powertrain }),
  };
}

export function parseHyundaiSample(value: unknown): HyundaiSample {
  if (
    !object(value) ||
    !isVehicle(value.vehicle) ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.vehicle.id)
  )
    throw new BackendError('저장된 샘플 응답을 확인할 수 없어요.', 502, 'invalid_response');
  return { vehicle: copyVehicle(value.vehicle), status: parseStatus(value.status) };
}

export function parseHyundaiSamplePreview(value: unknown): HyundaiSamplePreview {
  if (!object(value))
    throw new BackendError('현대 API 응답을 확인할 수 없어요.', 502, 'invalid_response');
  const status = parseStatus(value.status);
  if (status.transport_verified !== true)
    throw new BackendError('현대 API에서 확인된 차량 정보가 아니에요.', 502, 'invalid_response');
  if (value.savedVehicle !== undefined && !isVehicle(value.savedVehicle))
    throw new BackendError('저장된 샘플 차량 정보를 확인하지 못했어요.', 502, 'invalid_response');
  return { status, ...(isVehicle(value.savedVehicle) ? { savedVehicle: copyVehicle(value.savedVehicle) } : {}) };
}

export async function previewHyundaiSample(
  client: BackendClient,
  powertrain: Powertrain,
): Promise<HyundaiSamplePreview> {
  if (!['ICE', 'HYB', 'EV'].includes(powertrain))
    throw new BackendError('구동 방식을 선택해 주세요.');
  return parseHyundaiSamplePreview(
    await client.request<unknown>(`/vehicles/hyundai-sample/preview?powertrain=${powertrain}`, {
      method: 'POST',
    }),
  );
}

export async function readHyundaiSample(client: BackendClient): Promise<HyundaiSample> {
  return parseHyundaiSample(await client.request<unknown>('/vehicles/hyundai-sample'));
}

export async function importHyundaiSample(
  client: BackendClient,
  powertrain: Powertrain,
  identity?: HyundaiSampleIdentity,
): Promise<HyundaiSample> {
  if (!['ICE', 'HYB', 'EV'].includes(powertrain))
    throw new BackendError('앱에서 사용할 차량 분류를 선택해 주세요.', 400, 'invalid_vehicle');
  return parseHyundaiSample(
    await client.request<unknown>(`/vehicles/hyundai-sample?powertrain=${powertrain}`, {
      method: 'POST',
      ...(identity
        ? {
            body: {
              name: identity.name.trim(),
              ...(identity.model === undefined ? {} : { model: identity.model }),
              ...(identity.catalogId === undefined ? {} : { catalogId: identity.catalogId }),
              ...(identity.manufacturer === undefined
                ? {}
                : { manufacturer: identity.manufacturer }),
              ...(identity.modelName === undefined ? {} : { modelName: identity.modelName }),
              ...(identity.modelYear === undefined ? {} : { modelYear: identity.modelYear }),
              ...(identity.fuel === undefined ? {} : { fuel: identity.fuel }),
            },
          }
        : {}),
    }),
  );
}
