import { isVehicle } from '../domain/state';
import type { Vehicle } from '../domain/types';
import { BackendClient, BackendError } from './backend';

export interface HyundaiMockStatus {
  eligible: boolean;
  connected: boolean;
  source: 'hyundai_mock';
  is_mock: true;
  is_sample: false;
  live_supported: false;
  reason: 'synthetic_vehicle_available' | 'not_eligible';
  notice: string;
}

export interface HyundaiMockVehicle {
  vehicle: Vehicle;
  status: {
    source: 'hyundai_mock';
    is_mock: true;
    is_sample: false;
    live_verified: false;
    vehicle_profile_source: 'synthetic_avante_ad_2016';
    initial_odometer_km: number;
    created_at: string;
    notice: string;
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function notice(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
}

function invalidResponse(): BackendError {
  return new BackendError('현대 Mock 차량 응답을 확인할 수 없어요.', 502, 'invalid_response');
}

export function parseHyundaiMockStatus(value: unknown): HyundaiMockStatus {
  if (
    !object(value) ||
    typeof value.eligible !== 'boolean' ||
    typeof value.connected !== 'boolean' ||
    (!value.eligible && value.connected) ||
    value.source !== 'hyundai_mock' ||
    value.is_mock !== true ||
    value.is_sample !== false ||
    value.live_supported !== false ||
    value.reason !== (value.eligible ? 'synthetic_vehicle_available' : 'not_eligible') ||
    !notice(value.notice)
  )
    throw invalidResponse();
  return {
    eligible: value.eligible,
    connected: value.connected,
    source: 'hyundai_mock',
    is_mock: true,
    is_sample: false,
    live_supported: false,
    reason: value.eligible ? 'synthetic_vehicle_available' : 'not_eligible',
    notice: value.notice,
  };
}

export function parseHyundaiMockVehicle(value: unknown): HyundaiMockVehicle {
  if (!object(value) || !isVehicle(value.vehicle) || !object(value.status)) throw invalidResponse();
  const { vehicle, status } = value;
  if (
    !/^[A-Za-z0-9_-]{1,100}$/.test(vehicle.id) ||
    status.source !== 'hyundai_mock' ||
    status.is_mock !== true ||
    status.is_sample !== false ||
    status.live_verified !== false ||
    status.vehicle_profile_source !== 'synthetic_avante_ad_2016' ||
    status.initial_odometer_km !== 100000 ||
    typeof status.created_at !== 'string' ||
    status.created_at.length > 40 ||
    !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(status.created_at) ||
    !Number.isFinite(Date.parse(status.created_at)) ||
    !notice(status.notice)
  )
    throw invalidResponse();
  return {
    vehicle: {
      id: vehicle.id,
      name: vehicle.name,
      model: vehicle.model,
      powertrain: vehicle.powertrain,
      odometerKm: vehicle.odometerKm,
      createdAt: vehicle.createdAt,
      ...(vehicle.catalogId === undefined ? {} : { catalogId: vehicle.catalogId }),
      ...(vehicle.manufacturer === undefined ? {} : { manufacturer: vehicle.manufacturer }),
      ...(vehicle.modelName === undefined ? {} : { modelName: vehicle.modelName }),
      ...(vehicle.modelYear === undefined ? {} : { modelYear: vehicle.modelYear }),
      ...(vehicle.fuel === undefined ? {} : { fuel: vehicle.fuel }),
    },
    status: {
      source: 'hyundai_mock',
      is_mock: true,
      is_sample: false,
      live_verified: false,
      vehicle_profile_source: 'synthetic_avante_ad_2016',
      initial_odometer_km: status.initial_odometer_km,
      created_at: status.created_at,
      notice: status.notice,
    },
  };
}

export async function readHyundaiMockStatus(client: BackendClient): Promise<HyundaiMockStatus> {
  return parseHyundaiMockStatus(await client.request<unknown>('/vehicles/hyundai-mock/status'));
}

export async function importHyundaiMockVehicle(client: BackendClient): Promise<HyundaiMockVehicle> {
  return parseHyundaiMockVehicle(
    await client.request<unknown>('/vehicles/hyundai-mock', { method: 'POST' }),
  );
}
