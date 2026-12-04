import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AppState,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Speech from 'expo-speech';
import * as Location from 'expo-location';
import { Button, C, Icon, Notice, shared } from '../components/ui';
import NavigationMap from '../components/NavigationMap';
import { GPS_MAX_ACCURACY_METERS } from '../domain/gps';
import { distanceLabel, locateOnRoute, navigationPath } from '../domain/navigation';
import type { Coordinates, TripPlan } from '../domain/types';
import { backendMessage, type RouteEstimate } from '../services/backend';
import { useGuidanceRoute } from '../services/useGuidanceRoute';
import { useTripRecorder } from '../services/useTripRecorder';
import { useBackend } from '../state/BackendProvider';
import { PlaceSearchField } from './PlaceSearchField';
import EmergencyHelp from './EmergencyHelp';
import { currentDeviceLocation, type DeviceFix } from '../services/currentDeviceLocation';
import { watchForegroundPosition } from '../services/locationWatcher';

type Stops = { origin: Coordinates; destination: Coordinates };
export type NavigationStops = Pick<
  TripPlan,
  'origin' | 'destination' | 'originPoint' | 'destinationPoint'
>;
type Props = {
  plan: NavigationStops;
  vehicleId?: string;
  direct?: boolean;
  driveFirst?: boolean;
  startOnOpen?: boolean;
  calendarNavigation?: boolean;
  eventTitle?: string;
  onEnd: () => void;
  onStartLocation: (selected?: NavigationStops) => void;
  locationError: string | null;
};
const emptyPath: Coordinates[] = [];
const voiceAvailable =
  Platform.OS !== 'web' ||
  (typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    'SpeechSynthesisUtterance' in window);

export default function NavigationView({
  plan,
  vehicleId,
  direct = false,
  driveFirst = false,
  startOnOpen = false,
  calendarNavigation = false,
  eventTitle,
  onEnd,
  onStartLocation,
  locationError,
}: Props) {
  const insets = useSafeAreaInsets();
  const [showDriveMap, setShowDriveMap] = useState(driveFirst && !plan.destinationPoint);
  const [originFix, setOriginFix] = useState<Coordinates>();
  const [emergency, setEmergency] = useState(false);
  const [initialRoute, setInitialRoute] = useState<RouteEstimate>();
  const [name, setName] = useState(plan.destination);
  const [stops, setStops] = useState<Stops | null>(() =>
    plan.originPoint && plan.destinationPoint
      ? { origin: plan.originPoint, destination: plan.destinationPoint }
      : null,
  );
  const startedOnOpen = useRef(false);
  useEffect(() => {
    if (startOnOpen && !startedOnOpen.current) {
      startedOnOpen.current = true;
      onStartLocation();
    }
  }, [onStartLocation, startOnOpen]);
  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={emergency ? () => setEmergency(false) : onEnd}
    >
      <View style={[s.page, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={{ flex: 1, display: emergency ? 'none' : 'flex' }}>
          {stops ? (
            <Guidance
              stops={stops}
              initialRoute={initialRoute}
              eventTitle={eventTitle}
              vehicleId={vehicleId}
              destination={name}
              suspended={emergency}
              onEmergency={() => setEmergency(true)}
              onEnd={onEnd}
              onStartLocation={onStartLocation}
              locationError={locationError}
            />
          ) : showDriveMap ? (
            <DriveMapLanding
              onEnd={onEnd}
              onDestination={(fix) => {
                setOriginFix(fix);
                setShowDriveMap(false);
              }}
            />
          ) : (
            <SelectStops
              plan={originFix ? { ...plan, origin: '현재 위치', originPoint: originFix } : plan}
              direct={direct}
              calendarNavigation={calendarNavigation}
              onEnd={onEnd}
              onConfirm={(next, names, route) => {
                setInitialRoute(route);
                setStops(next);
                setName(names.destination);
                onStartLocation(names);
              }}
            />
          )}
        </View>
        {emergency && (
          <ScrollView contentContainerStyle={s.setup}>
            <Button
              title="길안내로 돌아가기"
              icon="arrow-left"
              variant="secondary"
              onPress={() => setEmergency(false)}
            />
            <Text accessibilityRole="header" style={shared.heading}>
              긴급 도움
            </Text>
            <EmergencyHelp vehicleId={vehicleId} />
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function SelectStops({
  plan,
  calendarNavigation,
  direct,
  onEnd,
  onConfirm,
}: {
  plan: NavigationStops;
  direct: boolean;
  calendarNavigation: boolean;
  onEnd: () => void;
  onConfirm: (stops: Stops, names: NavigationStops, route: RouteEstimate) => void;
}) {
  const [names, setNames] = useState({ origin: plan.origin, destination: plan.destination });
  const [points, setPoints] = useState({
    origin: plan.originPoint,
    destination: plan.destinationPoint,
  });
  const { height } = useWindowDimensions();
  const { client } = useBackend();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    points: typeof points;
    attempt: number;
    route?: RouteEstimate;
    error?: string;
  }>();
  useEffect(() => {
    if (!points.origin || !points.destination) return;
    const controller = new AbortController();
    void client
      .route(points.origin, points.destination, new Date().toISOString(), 0, 0, controller.signal)
      .then((route) => {
        if (controller.signal.aborted) return;
        if (!route.geometry || route.geometry.length < 2) {
          setResult({ points, attempt, error: '도로 경로를 받지 못했어요.' });
        } else {
          setResult({ points, attempt, route });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setResult({ points, attempt, error: backendMessage(error) });
      });
    return () => controller.abort();
  }, [client, points, attempt]);
  const current = result?.points === points && result.attempt === attempt ? result : undefined;
  const route = current?.route;
  const autoStarted = useRef(false);
  useEffect(() => {
    if (
      !calendarNavigation ||
      !route ||
      !points.origin ||
      !points.destination ||
      autoStarted.current
    )
      return;
    autoStarted.current = true;
    onConfirm(
      { origin: points.origin, destination: points.destination },
      { ...names, originPoint: points.origin, destinationPoint: points.destination },
      route,
    );
  }, [calendarNavigation, route, points, names, onConfirm]);
  const preview = useMemo(
    () => ({
      origin: points.origin,
      destination: points.destination,
      geometry: route?.geometry ?? emptyPath,
    }),
    [points, route],
  );
  const [active, setActive] = useState<'origin' | 'destination' | null>(
    direct && plan.destination ? 'destination' : null,
  );
  const locating = useRef<AbortController | null>(null);
  const [gpsMessage, setGpsMessage] = useState(
    direct && !plan.originPoint ? '출발 위치를 확인하고 있어요…' : '',
  );
  const locate = useCallback(() => {
    locating.current?.abort();
    const controller = new AbortController();
    locating.current = controller;
    void currentDeviceLocation(controller.signal)
      .then((fix) => {
        if (controller.signal.aborted) return;
        setNames((old) => ({ ...old, origin: '현재 위치' }));
        setPoints((old) => ({
          ...old,
          origin: { latitude: fix.latitude, longitude: fix.longitude },
        }));
        setGpsMessage('');
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setGpsMessage(error.message + ' 출발지를 직접 검색할 수도 있어요.');
      });
  }, []);
  useEffect(() => {
    if (direct && !plan.originPoint) locate();
    return () => locating.current?.abort();
  }, [direct, plan.originPoint, locate]);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.setup}>
      <Text accessibilityRole="header" style={shared.heading}>
        {direct ? '길찾기' : '안내할 장소를 확인해 주세요'}
      </Text>
      <View style={[s.preview, { height: Math.max(220, Math.min(380, height * 0.35)) }]}>
        <NavigationMap data={preview} position={null} />
      </View>
      {(direct ? (['destination', 'origin'] as const) : (['origin', 'destination'] as const)).map(
        (kind) => (
          <PlaceSearchField
            key={kind}
            kind={kind}
            selectExact={calendarNavigation && kind === 'destination'}
            initialQuery={kind === 'destination' && direct ? plan.destination : undefined}
            value={names[kind]}
            active={active === kind}
            onActivate={() => setActive(kind)}
            onDismiss={() => setActive(null)}
            onChange={(name) => {
              if (kind === 'origin') {
                locating.current?.abort();
                setGpsMessage('');
              }
              setNames((old) => ({ ...old, [kind]: name }));
              setPoints((old) => ({ ...old, [kind]: undefined }));
            }}
            onSelect={(place) => {
              if (kind === 'origin') {
                locating.current?.abort();
                setGpsMessage('');
              }
              setNames((old) => ({ ...old, [kind]: place.name }));
              setPoints((old) => ({
                ...old,
                [kind]: { longitude: place.longitude, latitude: place.latitude },
              }));
            }}
          />
        ),
      )}
      {direct && (
        <Button
          title="현재 위치를 출발지로"
          icon="crosshair"
          variant="secondary"
          onPress={() => {
            setGpsMessage('출발 위치를 확인하고 있어요…');
            locate();
          }}
        />
      )}
      {!!gpsMessage && <Text style={shared.muted}>{gpsMessage}</Text>}
      {route && (
        <Text accessibilityLiveRegion="polite" style={shared.text}>
          {route.source === 'mock' ? '예시 경로' : '자동차 경로'} ·{' '}
          {distanceLabel(route.distance_m)} · 약 {Math.ceil(route.duration_s / 60)}분
        </Text>
      )}
      {points.origin && points.destination && !current && (
        <Text style={shared.muted}>도로 경로를 찾고 있어요…</Text>
      )}
      {current?.error && (
        <>
          <Notice title={current.error} tone="error" />
          <Button
            title="경로 다시 찾기"
            variant="secondary"
            onPress={() => setAttempt((n) => n + 1)}
          />
        </>
      )}
      <Button
        title="이 경로로 안내 시작"
        disabled={!route}
        onPress={() => {
          if (route && points.origin && points.destination)
            onConfirm(
              { origin: points.origin, destination: points.destination },
              { ...names, originPoint: points.origin, destinationPoint: points.destination },
              route,
            );
        }}
      />
      <Button title="닫기" onPress={onEnd} variant="ghost" />
    </ScrollView>
  );
}

function useNavigationFix(enabled: boolean, gpsAttempt: number) {
  const [guestFix, setGuestFix] = useState<DeviceFix | null>(null);
  const [guestError, setGuestError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let subscription: Location.LocationSubscription | undefined;
    async function watch() {
      if (Platform.OS !== 'web' && !(await Location.requestForegroundPermissionsAsync()).granted)
        throw Error();
      if (closed) return;
      const sub = await watchForegroundPosition(
        ({ coords, timestamp }) => {
          if (!closed) {
            setGuestError('');
            setGuestFix({
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy: coords.accuracy,
              timestamp,
            });
          }
        },
        () => {
          if (!closed) {
            setGuestFix(null);
            setGuestError('위치 권한과 GPS 신호를 확인해 주세요.');
          }
        },
      );
      if (closed) sub.remove();
      else subscription = sub;
    }
    void watch().catch(() => {
      if (!closed) setGuestError('현재 위치를 확인할 수 없어요. 위치 권한을 허용해 주세요.');
    });
    return () => {
      closed = true;
      subscription?.remove();
    };
  }, [enabled, gpsAttempt]);
  return { guestFix, guestError };
}

// GPS callbacks drive the map. Wake once if a visible fix expires between callbacks.
function useFreshFix<T extends Coordinates & { timestamp: number }>(fix: T | null) {
  const timestamp = fix?.timestamp;
  const isFresh = useCallback(
    () => timestamp !== undefined && Math.abs(Date.now() - timestamp) < 30_000,
    [timestamp],
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      if (timestamp === undefined || !isFresh()) return () => {};
      const timer = setTimeout(notify, Math.max(0, timestamp + 30_000 - Date.now()));
      return () => clearTimeout(timer);
    },
    [timestamp, isFresh],
  );
  return useSyncExternalStore(subscribe, isFresh, () => false) ? fix : null;
}

function DriveMapLanding({
  onEnd,
  onDestination,
}: {
  onEnd: () => void;
  onDestination: (fix?: Coordinates) => void;
}) {
  const recorder = useTripRecorder();
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const sync = () =>
      setVisible(
        Platform.OS === 'web'
          ? document.visibilityState !== 'hidden'
          : AppState.currentState === 'active',
      );
    sync();
    const sub = AppState.addEventListener('change', sync);
    if (Platform.OS === 'web') document.addEventListener('visibilitychange', sync);
    return () => {
      sub.remove();
      if (Platform.OS === 'web') document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  const { guestFix, guestError } = useNavigationFix(visible && !recorder.activeTrip, 0);
  const reading = recorder.activeTrip ? recorder.position : guestFix;
  const accuracy = recorder.activeTrip ? recorder.accuracy : guestFix?.accuracy;
  const position = useFreshFix(
    visible && reading && accuracy != null && accuracy <= GPS_MAX_ACCURACY_METERS ? reading : null,
  );
  const data = useMemo(() => ({ geometry: emptyPath }), []);
  return (
    <>
      <View style={s.banner}>
        <Text accessibilityRole="header" style={s.headline}>
          DriveMate 내비
        </Text>
      </View>
      <NavigationMap data={data} position={position} />
      <View style={s.bottom}>
        <Text style={shared.muted}>
          {position ? '현재 위치에서 출발' : guestError || '현재 위치를 확인하고 있어요…'}
        </Text>
        <Button
          title="목적지 입력"
          icon="search"
          onPress={() =>
            onDestination(
              position ? { latitude: position.latitude, longitude: position.longitude } : undefined,
            )
          }
        />
        <Button title="닫기" variant="ghost" onPress={onEnd} />
      </View>
    </>
  );
}

function Guidance({
  stops,
  eventTitle,
  initialRoute,
  vehicleId,
  destination,
  onEnd,
  onStartLocation,
  locationError,
  suspended,
  onEmergency,
}: Omit<Props, 'plan'> & {
  stops: Stops;
  initialRoute?: RouteEstimate;
  destination: string;
  suspended: boolean;
  onEmergency: () => void;
}) {
  const { client } = useBackend();
  const recorder = useTripRecorder();
  const [sound, setSound] = useState(true);
  const [foreground, setVisible] = useState(true);
  const visible = foreground && !suspended;
  const [online, setOnline] = useState(
    () => Platform.OS !== 'web' || typeof navigator === 'undefined' || navigator.onLine !== false,
  );
  const lastSpoken = useRef('');
  const offSince = useRef<number | null>(null);
  const announced = useRef(false);
  const stopVoice = useCallback(() => {
    void Speech.stop().catch(() => {});
  }, []);
  useEffect(() => {
    if (suspended) stopVoice();
  }, [suspended, stopVoice]);
  useEffect(() => {
    const sync = () => {
      const active =
        Platform.OS === 'web'
          ? document.visibilityState !== 'hidden'
          : AppState.currentState === 'active';
      setVisible(active);
      if (!active) stopVoice();
    };
    sync();
    const sub = AppState.addEventListener('change', sync);
    const network = () => setOnline(navigator.onLine !== false);
    if (Platform.OS === 'web') {
      document.addEventListener('visibilitychange', sync);
      window.addEventListener('online', network);
      window.addEventListener('offline', network);
    }
    return () => {
      sub.remove();
      if (Platform.OS === 'web') {
        document.removeEventListener('visibilitychange', sync);
        window.removeEventListener('online', network);
        window.removeEventListener('offline', network);
      }
      stopVoice();
    };
  }, [stopVoice]);
  const [gpsAttempt, setGpsAttempt] = useState(0);
  const { guestFix, guestError } = useNavigationFix(!vehicleId && visible, gpsAttempt);
  const readingFix = vehicleId
    ? recorder.status === 'recording'
      ? recorder.position
      : null
    : guestFix;
  const accuracy = vehicleId ? recorder.accuracy : guestFix?.accuracy;
  const fix = useFreshFix(
    visible && accuracy != null && accuracy <= GPS_MAX_ACCURACY_METERS ? readingFix : null,
  );
  const { reading, refresh } = useGuidanceRoute(
    client,
    stops,
    fix,
    visible && online,
    initialRoute,
  );
  const { route, error, origin } = reading;
  const loading = !route && !error;
  const routePath = useMemo(() => (route ? navigationPath(route) : null), [route]);
  const mapData = useMemo(
    () => ({ origin, destination: stops.destination, geometry: route?.geometry ?? emptyPath }),
    [origin, stops.destination, route],
  );
  const [tracking, setTracking] = useState<{
    path: typeof routePath;
    fix: typeof fix;
    along: number;
    match: ReturnType<typeof locateOnRoute>;
  }>({ path: null, fix: null, along: 0, match: null });
  if (tracking.path !== routePath || tracking.fix !== fix) {
    const previous = tracking.path === routePath ? tracking.along : 0;
    const next = routePath && fix ? locateOnRoute(routePath, fix, previous) : null;
    setTracking({
      path: routePath,
      fix,
      along: next && next.separation <= 65 ? next.along : previous,
      match: next,
    });
  }
  const match = tracking.match;
  const off = !!match && match.separation > 65;
  useEffect(() => {
    if (!off || !visible || !fix || route?.source !== 'live') {
      offSince.current = null;
      return;
    }
    offSince.current ??= fix.timestamp;
    if (fix.timestamp - offSince.current >= 6000) refresh(false);
  }, [off, visible, fix, route, refresh]);
  const next = match?.turn;
  const arrived = !!match?.arrived && !off;
  const remaining = match && !off ? match.remaining : route?.distance_m;
  const headline = loading
    ? '경로를 찾고 있어요'
    : error && !route
      ? '경로를 확인해 주세요'
      : arrived
        ? '목적지에 도착했어요'
        : off
          ? '경로에서 벗어났어요'
          : !fix
            ? '현재 위치를 기다리고 있어요'
            : next
              ? next.guide.type === 101
                ? '목적지 방면으로 이동'
                : next.guide.instruction
              : '지도에서 경로를 확인해 주세요';
  useEffect(() => {
    if (!route || !visible || !sound || !voiceAvailable || route.source !== 'live') return;
    let phrase = '',
      key = '';
    if (!announced.current) {
      announced.current = true;
      key = 'start';
      phrase = eventTitle
        ? eventTitle + ' 일정의 경로 안내를 시작합니다.'
        : '경로 안내를 시작하겠습니다.';
    } else if (arrived) {
      key = 'arrival';
      phrase = '목적지에 도착했습니다.';
    } else if (off) {
      key = 'off';
      phrase = '경로에서 벗어났습니다.';
    } else if (next && match?.toTurn != null && match.toTurn <= 300) {
      const near = match.toTurn <= 55;
      key = [next.guide.longitude, next.guide.latitude, next.guide.instruction, near].join(':');
      phrase =
        (near ? '잠시 후 ' : '약 ' + Math.round(match.toTurn / 10) * 10 + '미터 앞에서 ') +
        (next.guide.type === 101 ? '목적지에 도착합니다.' : next.guide.instruction);
    }
    if (phrase && lastSpoken.current !== key) {
      lastSpoken.current = key;
      Speech.speak(phrase, { language: 'ko-KR' });
    }
  }, [route, visible, sound, arrived, off, next, match, eventTitle]);
  return (
    <>
      <View style={s.banner}>
        <View style={shared.between}>
          <Text style={s.eyebrow}>
            {route?.source === 'mock' ? '예시 경로' : eventTitle || 'DriveMate 길안내'}
          </Text>
          <Button title="긴급 도움" icon="phone" variant="danger" onPress={onEmergency} />
        </View>
        <Text accessibilityRole="header" style={s.headline}>
          {headline}
        </Text>
        {!off && !arrived && next && match?.toTurn != null && (
          <Text style={s.secondary}>약 {distanceLabel(match.toTurn)} 앞</Text>
        )}
      </View>
      <NavigationMap
        data={mapData}
        position={visible && fix ? (match && match.separation <= 20 ? match.projected : fix) : null}
      />
      <View style={s.bottom}>
        <View style={s.row}>
          <Icon name="map-pin" color={C.primary} />
          <Text numberOfLines={1} style={s.destination}>
            {destination}
          </Text>
        </View>
        {!!route && (
          <Text style={shared.muted}>
            {off ? '원래 경로' : fix ? '남은 경로' : '전체 경로'}{' '}
            {distanceLabel(remaining ?? route.distance_m)} · 예상 약{' '}
            {Math.max(
              0,
              Math.ceil(
                (route.duration_s / 60) *
                  ((remaining ?? route.distance_m) / Math.max(1, route.distance_m)),
              ),
            )}
            분
          </Text>
        )}
        {!online && (
          <Text style={shared.muted}>오프라인이에요. 연결이 돌아오면 경로 갱신을 재개해요.</Text>
        )}
        {error && <Notice title={error} tone="error" />}
        {!!locationError && !fix && <Text style={shared.muted}>{locationError}</Text>}
        {(off || error) && (
          <Button
            title={fix ? '현재 위치에서 경로 다시 찾기' : '경로 다시 찾기'}
            variant="secondary"
            onPress={() => refresh(true)}
            disabled={loading}
          />
        )}
        {!vehicleId && (
          <Text style={shared.muted}>
            {guestError || '차량을 등록하면 다음 주행부터 기록을 저장할 수 있어요.'}
          </Text>
        )}
        {!vehicleId && !!guestError && (
          <Button title="현재 위치 다시 연결" onPress={() => setGpsAttempt((n) => n + 1)} />
        )}
        {vehicleId && recorder.status !== 'recording' && recorder.status !== 'requesting' && (
          <Button title="현재 위치 연결" variant="secondary" onPress={() => onStartLocation()} />
        )}
        <View style={s.row}>
          <View style={s.flex}>
            <Button
              title={voiceAvailable ? (sound ? '음성 끄기' : '음성 켜기') : '음성 미지원'}
              disabled={!voiceAvailable}
              icon={sound ? 'volume-2' : 'volume-x'}
              variant="secondary"
              onPress={() => {
                if (sound) stopVoice();
                else lastSpoken.current = '';
                setSound(!sound);
              }}
            />
          </View>
          <View style={s.flex}>
            <Button title="안내 종료" icon="square" onPress={onEnd} />
          </View>
        </View>
      </View>
    </>
  );
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: C.surface },
  setup: { padding: 20, gap: 15 },
  preview: { overflow: 'hidden', borderRadius: 14, backgroundColor: '#eef2f8' },
  banner: { paddingHorizontal: 22, paddingVertical: 16, backgroundColor: '#102449', gap: 4 },
  eyebrow: { color: '#C5D9FF', fontSize: 13, fontWeight: '600' },
  headline: { color: 'white', fontSize: 23, fontWeight: '800' },
  secondary: { color: 'white', fontSize: 17 },
  bottom: { paddingHorizontal: 18, paddingVertical: 12, gap: 8 },
  destination: { flex: 1, color: C.ink, fontSize: 18, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  flex: { flex: 1 },
});
