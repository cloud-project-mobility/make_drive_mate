import * as Location from 'expo-location';
import { Platform } from 'react-native';

export type DeviceFix = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  timestamp: number;
};

/** Take one fresh foreground reading. A closed screen must never leave a watch running. */
export function currentDeviceLocation(signal: AbortSignal): Promise<DeviceFix> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let ended = false;
    const finish = (result: DeviceFix | Error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const cancel = () => finish(new Error('위치 확인을 종료했어요.'));
    const timeout = '새 위치를 받지 못했어요. 위치 권한과 GPS 신호를 확인해 주세요.';
    const timer = setTimeout(() => finish(new Error(timeout)), 18_000);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) {
      cancel();
      return;
    }
    void (async () => {
      if (Platform.OS !== 'web') {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (ended) return;
        if (!permission.granted)
          throw new Error(
            '위치 권한이 꺼져 있어요. 기기 설정에서 DriveMate의 위치를 허용해 주세요.',
          );
      }
      const accept = ({
        coords,
        timestamp,
      }: Pick<Location.LocationObject, 'timestamp'> & {
        coords: Pick<Location.LocationObject['coords'], 'latitude' | 'longitude' | 'accuracy'>;
      }) => {
        const now = Date.now();
        if (
          !Number.isFinite(timestamp) ||
          timestamp < started - 1000 ||
          timestamp > now + 1000 ||
          now - timestamp > 10_000 ||
          !Number.isFinite(coords.latitude) ||
          Math.abs(coords.latitude) > 90 ||
          !Number.isFinite(coords.longitude) ||
          Math.abs(coords.longitude) > 180
        )
          return;
        finish({
          latitude: coords.latitude,
          longitude: coords.longitude,
          timestamp,
          accuracy:
            coords.accuracy !== null && Number.isFinite(coords.accuracy) && coords.accuracy >= 0
              ? coords.accuracy
              : null,
        });
      };
      if (Platform.OS === 'web') {
        navigator.geolocation.getCurrentPosition(
          accept,
          (error) =>
            finish(
              new Error(
                error.code === 1
                  ? '위치 권한이 꺼져 있어요. 브라우저의 사이트 설정에서 위치를 허용해 주세요.'
                  : timeout,
              ),
            ),
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
        );
      } else {
        accept(await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }));
      }
    })().catch((error) =>
      finish(
        new Error(
          error instanceof Error && error.message.startsWith('위치 권한') ? error.message : timeout,
        ),
      ),
    );
  });
}
