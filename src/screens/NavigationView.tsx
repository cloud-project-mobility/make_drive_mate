import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Speech from 'expo-speech';
import { Button, C, Icon, Notice, shared } from '../components/ui';
import NavigationMap from '../components/NavigationMap';
import { GPS_MAX_ACCURACY_METERS } from '../domain/gps';
import { distanceLabel, locateOnRoute, navigationPath } from '../domain/navigation';
import type { Coordinates, TripPlan } from '../domain/types';
import { backendMessage, type RouteEstimate } from '../services/backend';
import { useTripRecorder } from '../services/useTripRecorder';
import { useBackend } from '../state/BackendProvider';
import { PlaceSearchField } from './PlaceSearchField';

type Stops = { origin: Coordinates; destination: Coordinates };
type Props = {
  plan: TripPlan;
  onEnd: () => void;
  onStartLocation: () => void;
  locationError: string | null;
};
const emptyPath: Coordinates[] = [];
const voiceAvailable =
  Platform.OS !== 'web' ||
  (typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    'SpeechSynthesisUtterance' in window);

export default function NavigationView({ plan, onEnd, onStartLocation, locationError }: Props) {
  const insets = useSafeAreaInsets();
  const [stops, setStops] = useState<Stops | null>(() =>
    plan.originPoint && plan.destinationPoint
      ? { origin: plan.originPoint, destination: plan.destinationPoint }
      : null,
  );
  return (
    <Modal visible animationType="slide" onRequestClose={onEnd}>
      <View style={[s.page, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        {stops ? (
          <Guidance
            stops={stops}
            destination={plan.destination}
            onEnd={onEnd}
            onStartLocation={onStartLocation}
            locationError={locationError}
          />
        ) : (
          <SelectStops
            plan={plan}
            onEnd={onEnd}
            onConfirm={(next) => {
              setStops(next);
              onStartLocation();
            }}
          />
        )}
      </View>
    </Modal>
  );
}

function SelectStops({
  plan,
  onEnd,
  onConfirm,
}: {
  plan: TripPlan;
  onEnd: () => void;
  onConfirm: (stops: Stops) => void;
}) {
  const [names, setNames] = useState({ origin: plan.origin, destination: plan.destination });
  const [points, setPoints] = useState({
    origin: plan.originPoint,
    destination: plan.destinationPoint,
  });
  const [active, setActive] = useState<'origin' | 'destination' | null>(null);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.setup}>
      <Text accessibilityRole="header" style={shared.heading}>
        안내할 장소를 확인해 주세요
      </Text>
      {(['origin', 'destination'] as const).map((kind) => (
        <PlaceSearchField
          key={kind}
          kind={kind}
          value={names[kind]}
          active={active === kind}
          onActivate={() => setActive(kind)}
          onDismiss={() => setActive(null)}
          onChange={(name) => {
            setNames((old) => ({ ...old, [kind]: name }));
            setPoints((old) => ({ ...old, [kind]: undefined }));
          }}
          onSelect={(place) => {
            setNames((old) => ({ ...old, [kind]: place.name }));
            setPoints((old) => ({
              ...old,
              [kind]: { longitude: place.longitude, latitude: place.latitude },
            }));
          }}
        />
      ))}
      <Text style={shared.muted}>검색 후보에서 위치를 고르면 실제 도로 경로를 찾을 수 있어요.</Text>
      <Button
        title="이 경로로 안내 시작"
        disabled={!points.origin || !points.destination}
        onPress={() => {
          if (points.origin && points.destination)
            onConfirm({ origin: points.origin, destination: points.destination });
        }}
      />
      <Button title="닫기" onPress={onEnd} variant="ghost" />
    </ScrollView>
  );
}

function Guidance({
  stops,
  destination,
  onEnd,
  onStartLocation,
  locationError,
}: Omit<Props, 'plan'> & { stops: Stops; destination: string }) {
  const { client } = useBackend();
  const recorder = useTripRecorder();
  const [query, setQuery] = useState({ origin: stops.origin });
  const [reading, setReading] = useState<{
    query: typeof query;
    route?: RouteEstimate;
    error?: string;
  } | null>(null);
  const loading = reading?.query !== query;
  const route = !loading ? reading?.route : undefined;
  const error = !loading ? reading?.error : undefined;
  const [sound, setSound] = useState(true);
  const [now, setNow] = useState(Date.now);
  const [visible, setVisible] = useState(true);
  const lastSpoken = useRef('');
  const lastReplan = useRef(0);
  const offSince = useRef<number | null>(null);
  const announced = useRef(false);
  const stopVoice = useCallback(() => {
    void Speech.stop().catch(() => {});
  }, []);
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
    if (Platform.OS === 'web') document.addEventListener('visibilitychange', sync);
    const timer = setInterval(() => setNow(Date.now()), 3000);
    return () => {
      clearInterval(timer);
      sub.remove();
      if (Platform.OS === 'web') document.removeEventListener('visibilitychange', sync);
      stopVoice();
    };
  }, [stopVoice]);
  useEffect(() => {
    const abort = new AbortController();
    stopVoice();
    lastSpoken.current = '';
    offSince.current = null;
    client
      .route(query.origin, stops.destination, new Date().toISOString(), 0, 0, abort.signal)
      .then((next) => {
        if (abort.signal.aborted) return;
        if (!next.geometry || next.geometry.length < 2) {
          setReading({ query, error: '도로 경로를 받지 못했어요. 다시 조회해 주세요.' });
        } else {
          setReading({ query, route: next });
        }
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setReading({ query, error: backendMessage(cause) });
      });
    return () => abort.abort();
  }, [query, stops.destination, client, stopVoice]);
  const routePath = useMemo(() => (route ? navigationPath(route) : null), [route]);
  const mapData = useMemo(
    () => ({
      origin: query.origin,
      destination: stops.destination,
      geometry: route?.geometry ?? emptyPath,
    }),
    [query, stops, route],
  );
  const fix =
    recorder.status === 'recording' &&
    recorder.position &&
    recorder.accuracy !== null &&
    recorder.accuracy <= GPS_MAX_ACCURACY_METERS &&
    Math.abs(now - recorder.position.timestamp) < 30000
      ? recorder.position
      : null;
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
  const reroute = useCallback((point: Coordinates) => {
    lastReplan.current = Date.now();
    setQuery({ origin: { longitude: point.longitude, latitude: point.latitude } });
  }, []);
  useEffect(() => {
    if (!off || !visible || !fix || route?.source !== 'live') {
      offSince.current = null;
      return;
    }
    offSince.current ??= fix.timestamp;
    if (fix.timestamp - offSince.current >= 6000 && Date.now() - lastReplan.current >= 30000)
      reroute(fix);
  }, [off, visible, fix, route, reroute]);
  const next = match?.turn;
  const arrived = !!match?.arrived && !off;
  const remaining = match && !off ? match.remaining : route?.distance_m;
  const headline = loading
    ? '경로를 찾고 있어요'
    : error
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
      phrase = '경로 안내를 시작하겠습니다.';
    } else if (arrived) {
      key = 'arrival';
      phrase = '목적지에 도착했습니다.';
    } else if (off) {
      key = 'off';
      phrase = '경로에서 벗어났습니다.';
    } else if (next && match?.toTurn != null && match.toTurn <= 300) {
      const near = match.toTurn <= 55;
      key = next.at + ':' + next.guide.instruction + ':' + near;
      phrase =
        (near ? '잠시 후 ' : '약 ' + Math.round(match.toTurn / 10) * 10 + '미터 앞에서 ') +
        (next.guide.type === 101 ? '목적지에 도착합니다.' : next.guide.instruction);
    }
    if (phrase && lastSpoken.current !== key) {
      lastSpoken.current = key;
      Speech.speak(phrase, { language: 'ko-KR' });
    }
  }, [route, visible, sound, arrived, off, next, match]);
  return (
    <>
      <View style={s.banner}>
        <Text style={s.eyebrow}>{route?.source === 'mock' ? '예시 경로' : 'DriveMate 길안내'}</Text>
        <Text accessibilityRole="header" style={s.headline}>
          {headline}
        </Text>
        {!off && !arrived && next && match?.toTurn != null && (
          <Text style={s.secondary}>약 {distanceLabel(match.toTurn)} 앞</Text>
        )}
      </View>
      <NavigationMap data={mapData} position={visible ? fix : null} />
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
        {error && <Notice title={error} tone="error" />}
        {!!locationError && !fix && <Text style={shared.muted}>{locationError}</Text>}
        {(off || error) && (
          <Button
            title={fix ? '현재 위치에서 경로 다시 찾기' : '경로 다시 찾기'}
            variant="secondary"
            onPress={() => reroute(fix ?? query.origin)}
            disabled={loading}
          />
        )}
        {recorder.status !== 'recording' && recorder.status !== 'requesting' && (
          <Button title="현재 위치 연결" variant="secondary" onPress={onStartLocation} />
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
  banner: { paddingHorizontal: 22, paddingVertical: 16, backgroundColor: '#102449', gap: 4 },
  eyebrow: { color: '#C5D9FF', fontSize: 13, fontWeight: '600' },
  headline: { color: 'white', fontSize: 23, fontWeight: '800' },
  secondary: { color: 'white', fontSize: 17 },
  bottom: { paddingHorizontal: 18, paddingVertical: 12, gap: 8 },
  destination: { flex: 1, color: C.ink, fontSize: 18, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  flex: { flex: 1 },
});
