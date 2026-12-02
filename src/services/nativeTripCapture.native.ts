import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { ActiveTrip } from '../domain/types';
import {
  createBackgroundTripJournal,
  type BackgroundTripRecord,
  type TripBinding,
} from './backgroundTripJournal';

export const BACKGROUND_LOCATION_TASK = 'drivemate-user-started-trip-v1';
const journal = createBackgroundTripJournal(AsyncStorage);
const errors = new Set<(message: string) => void>();
let nativeOperations: Promise<unknown> = Promise.resolve();
let generation = 0;
const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = nativeOperations.then(operation);
  nativeOperations = result.catch(() => undefined);
  return result;
};
async function stopNative() {
  if (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK))
    await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
}
async function failTask() {
  generation += 1;
  try {
    const saved = await journal.read();
    if (saved) await journal.pause({ scope: saved.scope, tripId: saved.trip.id });
  } finally {
    await serialize(stopNative).catch(() => undefined);
    for (const listener of errors)
      listener(
        '위치 신호나 기기 저장소를 확인할 수 없어 기록을 일시 정지했어요. 앱에서 확인 후 재개해 주세요.',
      );
  }
}

// This runs when the JS bundle is loaded for a headless event, before React mounts.
if (!TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)) {
  TaskManager.defineTask<{ locations: Location.LocationObject[] }>(
    BACKGROUND_LOCATION_TASK,
    async ({ data, error }) => {
      try {
        if (error || !Array.isArray(data?.locations)) return await failTask();
        const record = await journal.append(
          data.locations.map((location) => ({
            latitude: location.coords?.latitude,
            longitude: location.coords?.longitude,
            accuracy: location.coords?.accuracy,
            timestamp: location.timestamp,
          })),
        );
        if (!record || record.phase !== 'recording') await serialize(stopNative);
      } catch {
        await failTask().catch(() => undefined);
      }
    },
  );
}

export const nativeTripCapture = {
  async prepare(): Promise<{ enabled: boolean; notice: string | null }> {
    try {
      if (!(await TaskManager.isAvailableAsync()))
        return {
          enabled: false,
          notice:
            '이 앱 환경에서는 백그라운드 기록을 사용할 수 없어 화면을 보고 있을 때만 기록해요.',
        };
      let permission = await Location.getBackgroundPermissionsAsync();
      if (!permission.granted) permission = await Location.requestBackgroundPermissionsAsync();
      if (!permission.granted)
        return {
          enabled: false,
          notice:
            '백그라운드 위치 권한이 없어 다른 앱을 열면 기록이 일시 정지돼요. 계속 기록하려면 기기 설정에서 위치를 항상 허용해 주세요.',
        };
      let notice: string | null = null;
      if (Platform.OS === 'android') {
        try {
          await Notifications.setNotificationChannelAsync('trip-recording-notice', {
            name: '주행 기록 안내',
            importance: Notifications.AndroidImportance.DEFAULT,
          });
          const notification = await Notifications.requestPermissionsAsync();
          if (!notification.granted)
            notice =
              '알림 표시 권한이 꺼져 있어 기록 중 알림이 보이지 않을 수 있어요. 기기 설정에서 알림을 허용하면 기록 중 알림을 볼 수 있어요.';
        } catch {
          notice =
            '기록 중 알림 표시 권한을 확인하지 못했어요. 알림이 보이지 않으면 기기 알림 설정을 확인해 주세요.';
        }
      }
      return { enabled: true, notice };
    } catch {
      return {
        enabled: false,
        notice: '백그라운드 위치 권한을 확인하지 못해 화면을 보고 있을 때만 기록해요.',
      };
    }
  },
  async begin(scope: string | null, trip: ActiveTrip): Promise<BackgroundTripRecord> {
    const started = ++generation;
    return serialize(async () => {
      await stopNative();
      if (started !== generation) throw new Error('위치 기록 시작이 취소됐어요.');
      const record = await journal.begin(scope, trip);
      try {
        if (started !== generation) throw new Error('위치 기록 시작이 취소됐어요.');
        await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
          accuracy: Location.Accuracy.High,
          timeInterval: 1000,
          distanceInterval: 3,
          deferredUpdatesInterval: 1000,
          deferredUpdatesDistance: 3,
          activityType: Location.ActivityType.AutomotiveNavigation,
          pausesUpdatesAutomatically: false,
          showsBackgroundLocationIndicator: true,
          foregroundService: {
            notificationTitle: 'DriveMate 주행 기록 중',
            notificationBody:
              '화면을 잠그거나 다른 앱을 사용하는 동안에도 위치를 기록합니다. DriveMate에서 저장하거나 취소하면 종료됩니다.',
            killServiceOnDestroy: true,
          },
        });
        if (started !== generation) throw new Error('위치 기록 시작이 취소됐어요.');
        return record;
      } catch (error) {
        await journal.pause({ scope, tripId: trip.id });
        await stopNative().catch(() => undefined);
        throw error;
      }
    });
  },
  async reconcileIdle(scope: string | null): Promise<void> {
    generation += 1;
    await serialize(async () => {
      try {
        const record = await journal.read();
        if (record) {
          const restored = await journal.restore({ scope, tripId: record.trip.id });
          if (restored) await journal.pause({ scope, tripId: record.trip.id }, true);
        }
      } finally {
        // Corrupt/unavailable storage must not leave an orphan location service registered.
        await stopNative();
      }
    });
  },
  async restore(binding: TripBinding): Promise<BackgroundTripRecord | null> {
    return serialize(async () => {
      try {
        const record = await journal.restore(binding);
        if (!record || record.phase !== 'recording') {
          await stopNative();
          return record;
        }
        if (!(await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK)))
          return journal.pause(binding, true); // Never infer killed-process downtime or restart GPS merely by opening the app.
        return record;
      } catch (error) {
        await stopNative().catch(() => undefined);
        throw error;
      }
    });
  },
  async pause(binding: TripBinding): Promise<BackgroundTripRecord | null> {
    generation += 1;
    // Queue the durable pause barrier immediately, before waiting for a pending native start.
    const paused = journal.pause(binding);
    const stopped = serialize(stopNative);
    const [record] = await Promise.all([paused, stopped]);
    return record;
  },
  async cancel(binding: TripBinding): Promise<BackgroundTripRecord | null> {
    generation += 1;
    const cancelled = journal.cancel(binding);
    const stopped = serialize(stopNative);
    const [record] = await Promise.all([cancelled, stopped]);
    return record;
  },
  clear: (binding: TripBinding) => journal.clear(binding),
  subscribe(
    record: (record: BackgroundTripRecord | null) => void,
    failure: (message: string) => void,
  ) {
    const off = journal.subscribe(record);
    errors.add(failure);
    return () => {
      off();
      errors.delete(failure);
    };
  },
};
