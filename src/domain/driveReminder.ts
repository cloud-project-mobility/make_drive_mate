import { departureAt } from './helpers';
import type { Coordinates, TripPlan } from './types';

export const driveAction = 'drive';
export const driveCategory = 'drivemate_departure';
export type DriveReminder = {
  id: string;
  kind: 'plan' | 'calendar';
  account: string;
  title: string;
  location: string;
  time: number;
  route?: {
    origin: Coordinates;
    destination: Coordinates;
    arrival: number;
    walk: number;
    buffer: number;
  };
};

export function planReminder(plan: TripPlan, account = ''): DriveReminder {
  return {
    id: plan.id,
    kind: 'plan',
    account,
    title: plan.eventTitle || plan.destination,
    location: plan.destination,
    time: departureAt(plan)?.getTime() ?? 0,
    ...(plan.originPoint && plan.destinationPoint && plan.eventAt && plan.source !== 'sample'
      ? {
          route: {
            origin: plan.originPoint,
            destination: plan.destinationPoint,
            arrival: Date.parse(plan.eventAt),
            walk: plan.walkMinutes,
            buffer: plan.bufferMinutes,
          },
        }
      : {}),
  };
}

export function calendarReminder(
  account: string,
  event: {
    id: string;
    title: string;
    location?: string | null;
    start_at?: string | null;
    all_day: boolean;
  },
): DriveReminder | null {
  const time = Date.parse(event.start_at || '');
  const location = event.location?.trim();
  if (!account || event.all_day || !Number.isFinite(time) || !location) return null;
  return {
    id: 'calendar/' + account + '/' + event.id,
    kind: 'calendar',
    account,
    title: event.title,
    location: location.slice(0, 160),
    time,
  };
}

export function reminderTiming(r: DriveReminder, now: number) {
  if (!Number.isFinite(r.time) || r.time <= now) return null;
  const at = Math.min(r.time, Math.max(now + 1000, r.time - 600000));
  const minutes = Math.ceil((r.time - at) / 60000);
  const when = r.kind === 'plan' ? '출발' : '일정 시작';
  return {
    at,
    title: r.title + ' · ' + when + (minutes ? ' ' + minutes + '분 전' : ' 시간'),
    body: r.location + ' · 주행을 누르면 DriveMate 지도가 열려요.',
  };
}
