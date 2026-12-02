import { Platform } from 'react-native';
import type { BackendSession, BackendClient } from './backend';
import {
  driveAction,
  driveCategory,
  planReminder,
  reminderTiming,
  type DriveReminder,
} from '../domain/driveReminder';
import type { ActionResult, TripPlan } from '../domain/types';
import { createDepartureNotificationCoordinator } from '../domain/departureNotifications';

export const bindWebReminders = (_client: BackendClient, _account: string) => {};
export const logoutWebReminders = async (_account: string) => {};
export const clearTabReminders = () => {};
export const resumeWebPushSession = async (_client: BackendClient): Promise<BackendSession | null> => null;

export async function initializeDepartureNotifications(): Promise<void> {
  if (Platform.OS === 'web') return;
  const Notifications = await import('expo-notifications');
  await Notifications.setNotificationCategoryAsync(driveCategory, [
    { identifier: driveAction, buttonTitle: '주행', options: { opensAppToForeground: true } },
  ]);
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

export async function listScheduledDepartures(): Promise<{ planId: string; identifier: string }[]> {
  if (Platform.OS === 'web') return [];
  const Notifications = await import('expo-notifications');
  const notifications = await Notifications.getAllScheduledNotificationsAsync();
  return notifications.flatMap((notification) =>
    typeof notification.content.data?.planId === 'string'
      ? [{ planId: notification.content.data.planId, identifier: notification.identifier }]
      : [],
  );
}

async function settleCancellations(operations: Promise<unknown>[]): Promise<void> {
  // A failed cancellation cannot release the queue while another native write
  // could still remove a later request with the same deterministic identifier.
  const results = await Promise.allSettled(operations);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

async function performCancel(planId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  const Notifications = await import('expo-notifications');
  const scheduled = await listScheduledDepartures();
  await settleCancellations(
    scheduled
      .filter((item) => item.planId === planId)
      .map((item) => Notifications.cancelScheduledNotificationAsync(item.identifier)),
  );
}

async function performCancelAll(): Promise<void> {
  if (Platform.OS === 'web') return;
  const Notifications = await import('expo-notifications');
  const scheduled = await listScheduledDepartures();
  await settleCancellations(
    scheduled.map((item) => Notifications.cancelScheduledNotificationAsync(item.identifier)),
  );
}

/** Called only after an explicit tap; requesting a plan never requests permissions by itself. */
async function performSchedule(
  reminder: DriveReminder,
): Promise<ActionResult & { identifier?: string }> {
  if (Platform.OS === 'web')
    return {
      ok: false,
      error:
        '출발 알림은 iOS·Android 앱에서 사용할 수 있어요. 웹에서는 권장 출발 시간을 확인해 주세요.',
    };
  if (!reminderTiming(reminder, Date.now()))
    return {
      ok: false,
      error:
        '출발 시간이 이미 지났거나 일정 시간이 없어요. 미래의 일정으로 새 계획을 만들어 주세요.',
    };
  try {
    const Notifications = await import('expo-notifications');
    if (Platform.OS === 'android')
      await Notifications.setNotificationChannelAsync('departures', {
        name: '출발 알림',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted)
      return {
        ok: false,
        error: '알림 권한이 꺼져 있어요. 기기 설정에서 알림을 허용한 뒤 다시 시도해 주세요.',
      };
    await initializeDepartureNotifications();
    // Permission dialogs and native setup may outlast the planned departure.
    const alert = reminderTiming(reminder, Date.now());
    if (!alert)
      return {
        ok: false,
        error: '알림을 준비하는 동안 출발 시간이 지났어요. 이동 계획을 확인해 주세요.',
      };
    // A deterministic identifier replaces this plan's prior request without deleting a working alarm first.
    const identifier = await Notifications.scheduleNotificationAsync({
      identifier: `departure-${reminder.id}`,
      content: {
        title: alert.title,
        body: alert.body,
        categoryIdentifier: driveCategory,
        data: {
          planId: reminder.id,
          account: reminder.account,
          kind: reminder.kind,
          ...(reminder.kind === 'calendar'
            ? { location: reminder.location, title: reminder.title }
            : {}),
        },
        sound: 'default',
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(alert.at),
        channelId: 'departures',
      },
    });
    return { ok: true, identifier };
  } catch {
    return {
      ok: false,
      error: '기기에 출발 알림을 등록하지 못했어요. 앱의 알림 권한과 기기 설정을 확인해 주세요.',
    };
  }
}

const coordinator = createDepartureNotificationCoordinator<DriveReminder>({
  schedule: performSchedule,
  cancel: performCancel,
  cancelAll: performCancelAll,
});

/** Await before deleting a plan or its vehicle; failed cancellation must block deletion. */
export const cancelDeparture = coordinator.cancel;

/** Also waits for pending schedules; await before restoring or resetting all local data. */
export const cancelAllDepartures = coordinator.cancelAll;

/** Called only after an explicit tap; no startup permission request. */
export const scheduleDriveReminder = coordinator.schedule;
export const scheduleDeparture = (plan: TripPlan, account?: string) =>
  scheduleDriveReminder(planReminder(plan, account));

export type ReminderAction = {
  id: string;
  account: string;
  location?: string;
  title?: string;
  token: string;
};
export async function listenForDriveAction(open: (action: ReminderAction) => void) {
  const n = await import('expo-notifications');
  const receive = (response: import('expo-notifications').NotificationResponse) => {
    const request = response.notification.request;
    const data = request.content.data;
    if (
      !(
        response.actionIdentifier === driveAction ||
        response.actionIdentifier === n.DEFAULT_ACTION_IDENTIFIER
      ) ||
      typeof data?.planId !== 'string' ||
      request.identifier !== 'departure-' + data.planId
    )
      return;
    open({
      id: data.planId,
      account: typeof data.account === 'string' ? data.account : '',
      location:
        data.kind === 'calendar' && typeof data.location === 'string' ? data.location : undefined,
      title: typeof data.title === 'string' ? data.title : undefined,
      token: request.identifier + '/' + response.notification.date,
    });
  };
  const subscription = n.addNotificationResponseReceivedListener(receive);
  const last = n.getLastNotificationResponse();
  if (last) receive(last);
  return () => subscription.remove();
}
export async function clearDriveAction(token: string) {
  const n = await import('expo-notifications');
  const latest = n.getLastNotificationResponse()?.notification;
  if (latest && latest.request.identifier + '/' + latest.date === token) n.clearLastNotificationResponse();
}
