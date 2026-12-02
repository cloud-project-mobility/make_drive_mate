import assert from 'node:assert/strict';
import test from 'node:test';
import { searchLaunchSpecs } from './launchSpecs';

test('launch spec search filters exact model year and trim before vector ranking', () => {
  assert.equal(searchLaunchSpecs('2021 아이오닉 5 길이')[0].row.length, 4635);
  const hit = searchLaunchSpecs('IONIQ 6 77.4kWh')[0];
  assert.equal(hit.row.year, 2022);
  assert.ok(hit.score > 0);
  for (const q of [
    '2023 아이오닉 6 제원',
    '아이오닉 5 N 사진',
    '아이오닉 6 AWD 출력',
    '아이오닉 6 20인치 전장',
    '아이오닉 5 77.4kWh',
  ]) {
    assert.deepEqual(searchLaunchSpecs(q), []);
  }
  assert.deepEqual(
    searchLaunchSpecs('내 차 제원', {
      make: '현대',
      model: '아이오닉 5',
      model_year: 2024,
      fuel: null,
    }),
    [],
  );
  assert.equal(searchLaunchSpecs('아이오닉 6 사진')[0].topic, 'photo');
});

test('registered combustion model never borrows an electric, diesel or another model’s specifications', () => {
  const owner = { make: '현대', model: '아반떼', model_year: 2016, fuel: '휘발유' };
  assert.equal(searchLaunchSpecs('내 차 배기량', owner)[0].row.displacementCc, 1591);
  assert.deepEqual(searchLaunchSpecs('2022 아이오닉 6 사진', owner), []);
  assert.deepEqual(searchLaunchSpecs('배기량', { ...owner, fuel: '경유' }), []);
});
