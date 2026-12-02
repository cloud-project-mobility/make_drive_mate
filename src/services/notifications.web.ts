import { createDepartureNotificationCoordinator } from '../domain/departureNotifications';
import { planReminder, reminderTiming, type DriveReminder } from '../domain/driveReminder';
import type { TripPlan } from '../domain/types';
import type { ReminderAction } from './notifications';

type Due = { reminder: DriveReminder; title: string };
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const visible = new Map<string, Notification>();
const listeners = new Set<(action: ReminderAction) => void>();
const banners = new Set<(due: Due | null) => void>();
let current: Due | null = null;

export function watchDue(listener: (due: Due | null) => void) {
  banners.add(listener);
  listener(current);
  return () => {
    banners.delete(listener);
  };
}
export function dismissDue() {
  current = null;
  for (const cb of banners) cb(null);
}
export function driveFromReminder(r: DriveReminder) {
  visible.get(r.id)?.close();
  visible.delete(r.id);
  dismissDue();
  for (const cb of listeners)
    cb({
      id: r.id,
      account: r.account,
      title: r.title,
      location: r.kind === 'calendar' ? r.location : undefined,
      token: r.id + '/' + r.time,
    });
}
async function cancel(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  visible.get(id)?.close();
  visible.delete(id);
  if (current?.reminder.id === id) dismissDue();
}
async function schedule(reminder: DriveReminder) {
  if (!reminderTiming(reminder, Date.now()))
    return { ok: false as const, error: '이미 시간이 지난 일정이에요.' };
  if ('Notification' in window && Notification.permission === 'default') {
    // Browsers without OS notifications still deliver the opted-in reminder inside this tab.
    try {
      await Notification.requestPermission();
    } catch {
      /* in-app delivery */
    }
  }
  const alert = reminderTiming(reminder, Date.now());
  if (!alert) return { ok: false as const, error: '일정 시간이 지났어요.' };
  await cancel(reminder.id);
  function arm() {
    const wait = alert!.at - Date.now();
    if (wait > 0) {
      timers.set(reminder.id, setTimeout(arm, Math.min(wait, 2147483647)));
      return;
    }
    timers.delete(reminder.id);
    if (Date.now() > reminder.time + 60000) return;
    current = { reminder, title: alert!.title };
    for (const cb of banners) cb(current);
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const note = new Notification(alert!.title, { body: alert!.body, tag: reminder.id });
        visible.set(reminder.id, note);
        note.onclick = () => {
          window.focus();
          driveFromReminder(reminder);
        };
      } catch {
        /* Some mobile browsers only support notifications from service workers. */
      }
    }
  }
  arm();
  return { ok: true as const, identifier: reminder.id };
}

const coordinator = createDepartureNotificationCoordinator<DriveReminder>({
  schedule,
  cancel,
  async cancelAll() {
    for (const id of new Set([...timers.keys(), ...visible.keys()])) await cancel(id);
    dismissDue();
  },
});
export const initializeDepartureNotifications = async () => {};
export const listScheduledDepartures = async () =>
  [...timers.keys()].map((planId) => ({ planId, identifier: planId }));
export const scheduleDriveReminder = coordinator.schedule;
export const scheduleDeparture = (plan: TripPlan, account?: string) =>
  scheduleDriveReminder(planReminder(plan, account));
export const cancelDeparture = coordinator.cancel;
export const cancelAllDepartures = coordinator.cancelAll;
export async function listenForDriveAction(open: (action: ReminderAction) => void) {
  listeners.add(open);
  return () => {
    listeners.delete(open);
  };
}
export const clearDriveAction = async (_token: string) => {};
