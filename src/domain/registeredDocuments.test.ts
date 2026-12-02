import assert from 'node:assert/strict';
import test from 'node:test';
import { registeredDocuments, registeredManualIdentity } from './registeredDocuments';
import type { Vehicle } from './types';

const car: Vehicle = {
  id: 'synthetic', name: '출근차', model: '현대 아반떼 · 2016', modelYear: 2016,
  modelName: '아반떼', manufacturer: '현대', powertrain: 'ICE', fuel: '가솔린',
  odometerKm: 100000, createdAt: '2026-12-03T00:00:00Z',
};

test('manual entry and linked vehicle resolve to the same generation and year', () => {
  for (const vehicle of [car, { ...car, catalogId: 'avante-ad-2016' }]) {
    assert.deepEqual(registeredDocuments(vehicle).manuals.map(d => d.document_id), ['avante-ad-2016']);
    assert.equal(registeredDocuments(vehicle).specs[0].row.displacementCc, 1591);
    assert.equal(registeredManualIdentity(vehicle).model_year, 2016);
  }
  assert.deepEqual(registeredDocuments({ ...car, fuel: '경유' }).manuals, []);
  assert.deepEqual(registeredDocuments({ ...car, modelYear: 2021 }).manuals, []);
  assert.equal(registeredManualIdentity({ ...car, powertrain: 'HYB' }).model, null);
  assert.deepEqual(registeredDocuments(undefined), { manuals: [], specs: [] });
});
