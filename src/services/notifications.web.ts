import { createDepartureNotificationCoordinator } from '../domain/departureNotifications';
import { planReminder, reminderTiming, type DriveReminder } from '../domain/driveReminder';
import type { TripPlan } from '../domain/types';
import type { ReminderAction } from './notifications';

import {
  supportsPush,
  reservePush,
  cancelPush,
  scheduledPush,
  readPushAction,
  clearPushAction,
  forgetWebReminders,
} from './browserPush.web';
export { bindWebReminders, resumeWebPushSession } from './browserPush.web';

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
function cancelTimer(id: string) {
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
  if (supportsPush() && Notification.permission === 'granted' && reminder.account) {
    await reservePush(reminder);
    cancelTimer(reminder.id);
    return { ok: true as const, identifier: reminder.id, delivery: 'push' as const };
  }
  cancelTimer(reminder.id);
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
  return { ok: true as const, identifier: reminder.id, delivery: 'tab' as const };
}

const coordinator = createDepartureNotificationCoordinator<DriveReminder>({
  schedule,
  async cancel(id) {
    cancelTimer(id);
    await cancelPush(id);
  },
  async cancelAll() {
    for (const id of new Set([...timers.keys(), ...visible.keys()])) cancelTimer(id);
    await cancelPush();
    dismissDue();
  },
});
export const initializeDepartureNotifications = async () => {};
export const listScheduledDepartures = async () =>
  [...new Set([...timers.keys(), ...(await scheduledPush()).map((r) => r.id)])].map((planId) => ({
    planId,
    identifier: planId,
  }));
export const scheduleDriveReminder = coordinator.schedule;
export const scheduleDeparture = (plan: TripPlan, account?: string) =>
  scheduleDriveReminder(planReminder(plan, account));
export const cancelDeparture = coordinator.cancel;
export const cancelAllDepartures = coordinator.cancelAll;
export async function listenForDriveAction(open: (action: ReminderAction) => void) {
  listeners.add(open);
  let active = true;
  const read = async () => {
    const action = await readPushAction();
    if (action && active) open(action);
  };
  const receive = (message: MessageEvent) => {
    if (message.data?.type === 'drivemate-drive-action') void read().catch(() => {});
  };
  navigator.serviceWorker?.addEventListener('message', receive);
  await read().catch(() => {});
  return () => {
    active = false;
    listeners.delete(open);
    navigator.serviceWorker?.removeEventListener('message', receive);
  };
}
export const clearDriveAction = clearPushAction;
export async function logoutWebReminders(account: string) {
  try {
    await coordinator.cancelAll();
  } finally {
    await forgetWebReminders(account);
  }
}
export function clearTabReminders() {
  for (const id of new Set([...timers.keys(), ...visible.keys()])) cancelTimer(id);
  dismissDue();
}
