import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHyundaiMockStatus, parseHyundaiMockVehicle } from '../services/hyundaiMock';

const vehicle = {
  id: 'synthetic-car-1',
  name: '아반떼 Mock',
  model: '현대 아반떼 · 2016',
  powertrain: 'ICE',
  odometerKm: 100123,
  createdAt: '2026-12-02T00:00:00Z',
  catalogId: 'avante-ad-2016',
  manufacturer: '현대',
  modelName: '아반떼',
  modelYear: 2016,
  fuel: '휘발유',
};
const status = {
  source: 'hyundai_mock',
  is_mock: true,
  is_sample: false,
  live_verified: false,
  vehicle_profile_source: 'synthetic_avante_ad_2016',
  initial_odometer_km: 100000,
  created_at: '2026-12-02T00:00:00Z',
  notice: '직접 만든 Mock 차량입니다.',
};

test('mock import preserves saved distance and model identity for catalog and existing analysis', () => {
  const result = parseHyundaiMockVehicle({ vehicle: { ...vehicle, secret: 'discard' }, status });
  assert.deepEqual(result.vehicle, vehicle);
  assert.equal(result.vehicle.odometerKm, 100123);
  assert.equal(result.status.initial_odometer_km, 100000);
  assert.equal('secret' in result.vehicle, false);
});

test('mock import rejects live or official sample provenance and invalid vehicle payloads', () => {
  for (const invalid of [
    { ...status, source: 'hyundai_sample' },
    { ...status, is_mock: false },
    { ...status, is_sample: true },
    { ...status, live_verified: true },
    { ...status, vehicle_profile_source: 'real_vehicle' },
    { ...status, created_at: '2026-12-02' },
    { ...status, initial_odometer_km: -1 },
  ])
    assert.throws(() => parseHyundaiMockVehicle({ vehicle, status: invalid }));
  assert.throws(() => parseHyundaiMockVehicle({ vehicle: { ...vehicle, odometerKm: -1 }, status }));
  assert.throws(() => parseHyundaiMockVehicle({ vehicle: { ...vehicle, id: '../other' }, status }));
});

test('status cannot imply a connected mock for an ineligible or live account', () => {
  const eligible = {
    eligible: true,
    connected: false,
    source: 'hyundai_mock',
    is_mock: true,
    is_sample: false,
    live_supported: false,
    reason: 'synthetic_vehicle_available',
    notice: 'Mock 차량',
  };
  assert.equal(parseHyundaiMockStatus(eligible).eligible, true);
  assert.equal(
    parseHyundaiMockStatus({ ...eligible, eligible: false, reason: 'not_eligible' }).eligible,
    false,
  );
  assert.throws(() =>
    parseHyundaiMockStatus({
      ...eligible,
      eligible: false,
      connected: true,
      reason: 'not_eligible',
    }),
  );
  assert.throws(() => parseHyundaiMockStatus({ ...eligible, live_supported: true }));
  assert.throws(() => parseHyundaiMockStatus({ ...eligible, reason: 'not_eligible' }));
});
