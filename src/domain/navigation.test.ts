import test from 'node:test';
import assert from 'node:assert/strict';
import { navigationPath, locateOnRoute } from './navigation';
import type { RouteEstimate } from '../services/backend';

test('guidance advances along the road, separates off-route fixes and recognizes arrival', () => {
  const points = [127, 127.001, 127.002].map((longitude) => ({ longitude, latitude: 37 }));
  const route: RouteEstimate = {
    source: 'live',
    distance_m: 180,
    duration_s: 60,
    computed_at: '',
    expires_at: '',
    arrival_at: '',
    departure_at: '',
    geometry: points,
    guides: [
      { ...points[0], instruction: '출발지', distance_m: 0, type: 100 },
      { ...points[1], instruction: '우회전', distance_m: 90, type: 2 },
      { ...points[2], instruction: '목적지', distance_m: 90, type: 101 },
    ],
  };
  const path = navigationPath(route);
  assert.equal(locateOnRoute(path, points[0])?.turn?.guide.instruction, '우회전');
  assert.equal(locateOnRoute(path, { longitude: 127.0015, latitude: 37 })?.turn?.guide.type, 101);
  assert.equal(locateOnRoute(path, points[2])?.arrived, true);
  const away = locateOnRoute(path, { longitude: 127.002, latitude: 37.01 });
  assert.ok(away && away.separation > 500 && !away.arrived);
  assert.equal(locateOnRoute(navigationPath({ ...route, geometry: [] }), points[0]), null);
});
