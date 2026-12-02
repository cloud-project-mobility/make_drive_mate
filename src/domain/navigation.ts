import { haversineMeters } from './gps';
import type { Coordinates } from './types';
import type { RouteEstimate, RouteGuide } from '../services/backend';

export type NavigationMapData = {
  origin?: Coordinates;
  destination?: Coordinates;
  geometry: Coordinates[];
  devices?: (Coordinates & { label: string })[];
};
export type NavigationMapProps = { data: NavigationMapData; position: Coordinates | null };
export const navigationMapPath =
  '/assets/navigation/route-map-v1.html#' +
  encodeURIComponent(process.env.EXPO_PUBLIC_KAKAO_JAVASCRIPT_KEY?.trim() ?? '');

export function navigationPath(route: RouteEstimate) {
  const points = route.geometry ?? [];
  const offsets = [0];
  for (let i = 1; i < points.length; i++) {
    offsets.push(offsets[i - 1] + haversineMeters(points[i - 1], points[i]));
  }
  let distance = 0;
  const turns: { at: number; guide: RouteGuide }[] = [];
  for (const guide of route.guides ?? []) {
    distance += guide.distance_m;
    if (guide.type !== 100 && guide.instruction.trim()) turns.push({ at: distance, guide });
  }
  return {
    points,
    offsets,
    length: offsets[offsets.length - 1],
    distance: route.distance_m,
    turns,
  };
}

export function locateOnRoute(
  path: ReturnType<typeof navigationPath>,
  fix: Coordinates,
  previous = 0,
) {
  if (path.points.length < 2 || path.length <= 0) return null;
  const scale = Math.cos((fix.latitude * Math.PI) / 180);
  let best = Infinity,
    along = 0;
  let projected = fix;
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1],
      b = path.points[i];
    const dx = (b.longitude - a.longitude) * scale;
    const dy = b.latitude - a.latitude;
    const norm = dx * dx + dy * dy;
    if (!norm) continue;
    const t = Math.min(
      1,
      Math.max(
        0,
        ((fix.longitude - a.longitude) * scale * dx + (fix.latitude - a.latitude) * dy) / norm,
      ),
    );
    const separation =
      Math.hypot(
        (a.longitude - fix.longitude) * scale + dx * t,
        a.latitude - fix.latitude + dy * t,
      ) * 111195;
    const progress =
      ((path.offsets[i - 1] + t * (path.offsets[i] - path.offsets[i - 1])) / path.length) *
      path.distance;
    if (
      separation < best - 4 ||
      (Math.abs(separation - best) <= 4 &&
        Math.abs(progress - previous) < Math.abs(along - previous))
    ) {
      best = separation;
      along = progress;
      projected = { latitude: a.latitude + dy * t, longitude: a.longitude + (b.longitude - a.longitude) * t };
    }
  }
  const remaining = Math.max(0, path.distance - along);
  const arrived =
    remaining <= 40 && haversineMeters(fix, path.points[path.points.length - 1]) <= 35;
  const turn = path.turns.find((item) => item.at >= along - 5);
  return {
    along,
    remaining,
    separation: best,
    projected,
    arrived,
    turn,
    toTurn: turn ? Math.max(0, turn.at - along) : null,
  };
}

export function distanceLabel(meters: number) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters / 10) * 10} m`;
}
