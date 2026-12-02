import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Chip, Notice, shared } from '../components/ui';
import { useBackend } from '../state/BackendProvider';
import { useRoutePolling } from '../services/useRoutePolling';
import { currentDeviceLocation } from '../services/currentDeviceLocation';
import { PlaceSearchField } from './PlaceSearchField';
import { useMounted } from '../services/useMounted';
import {
  backendMessage,
  type CalendarEvent,
  type Place,
  type ProviderSource,
  type RouteEstimate,
} from '../services/backend';

function CalendarImportContent({
  onSelect,
}: {
  onSelect: (event: CalendarEvent, source: ProviderSource) => void;
}) {
  const { session, client, isCurrentClient } = useBackend();
  const isMounted = useMounted();
  const pending = useRef(false);
  const [events, setEvents] = useState<{ source: ProviderSource; events: CalendarEvent[] } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (pending.current || !session || !isCurrentClient(client)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setEvents(null);
    try {
      const next = await client.calendar();
      if (isMounted() && isCurrentClient(client)) setEvents(next);
    } catch (cause) {
      if (isMounted() && isCurrentClient(client)) setError(backendMessage(cause));
    } finally {
      pending.current = false;
      if (isMounted() && isCurrentClient(client)) setBusy(false);
    }
  }, [client, isCurrentClient, isMounted, session]);
  useEffect(() => {
    if (session?.user.auth_provider !== 'google' || pending.current || !isCurrentClient(client))
      return;
    pending.current = true;
    void client
      .calendar()
      .then(
        (next) => {
          if (isMounted() && isCurrentClient(client)) setEvents(next);
        },
        (cause) => {
          if (isMounted() && isCurrentClient(client)) setError(backendMessage(cause));
        },
      )
      .finally(() => {
        pending.current = false;
      });
  }, [client, isCurrentClient, isMounted, session?.user.auth_provider]);
  return (
    <View style={shared.stack}>
      <Button
        title="캘린더 일정 새로고침"
        onPress={load}
        disabled={!session}
        loading={busy}
        variant="secondary"
        icon="calendar"
      />
      {!session && (
        <Text style={shared.muted}>
          Google로 로그인하고 캘린더 읽기에 동의하면 일정의 제목·시간·장소를 가져와요.
        </Text>
      )}
      {error ? <Notice title={error} tone="error" /> : null}
      {events && (
        <>
          <Chip
            label={
              events.source === 'mock' ? '서버 예시 일정 · Google 연결 안 됨' : '연결된 캘린더 일정'
            }
          />
          <Text style={shared.muted}>
            일정을 선택하면 도착 시간과 장소를 채워요. 도착지는 카카오 검색 결과에서 확인하고, 계획
            저장 후 출발 알림을 켤 수 있어요.
          </Text>
          {!events.events.length && <Text style={shared.muted}>가져올 일정이 없어요.</Text>}
          {events.events.map((event) => (
            <View key={event.id} style={shared.stack}>
              <Text style={shared.text}>
                {event.title} ·{' '}
                {event.all_day
                  ? `${event.start_date} 종일`
                  : event.start_at
                    ? new Date(event.start_at).toLocaleString('ko-KR')
                    : '시간 미정'}
              </Text>
              <Text style={shared.muted}>
                {event.location || '장소 없음 · 도착지를 직접 입력해 주세요.'}
              </Text>
              {!event.all_day && event.end_at ? (
                <Text style={shared.muted}>
                  종료: {new Date(event.end_at).toLocaleString('ko-KR')}
                </Text>
              ) : null}
              <Button
                title={`${event.title} 일정 선택`}
                onPress={() => onSelect(event, events.source)}
                variant="secondary"
              />
            </View>
          ))}
        </>
      )}
    </View>
  );
}

function BackendRouteSearchContent({
  origin,
  destination,
  originError,
  destinationError,
  originLocated,
  destinationLocated,
  arrivalAt,
  walkMinutes,
  bufferMinutes,
  onOrigin,
  onDestination,
  selectionRevision,
  onSelectionChanged,
  onEstimate,
}: {
  origin: string;
  destination: string;
  originError?: string;
  destinationError?: string;
  originLocated: boolean;
  destinationLocated: boolean;
  arrivalAt: string | null;
  walkMinutes: number | null;
  bufferMinutes: number | null;
  onOrigin: (name: string) => void;
  onDestination: (name: string) => void;
  selectionRevision: number;
  onSelectionChanged: (
    kind: 'origin' | 'destination',
    place: Place,
    source: ProviderSource,
  ) => void;
  onEstimate: (estimate: RouteEstimate, origin: Place, destination: Place) => void;
}) {
  const { session, client } = useBackend();
  const [originPlace, setOriginPlace] = useState<Place | null>(null);
  const [destinationPlace, setDestinationPlace] = useState<Place | null>(null);
  const [activeField, setActiveField] = useState<'origin' | 'destination' | null>(null);
  const [error, setError] = useState('');
  const locationRead = useRef<AbortController | null>(null);
  const [locating, setLocating] = useState(false);
  useEffect(() => () => locationRead.current?.abort(), []);
  async function locateOrigin() {
    if (locationRead.current) return;
    const controller = new AbortController();
    locationRead.current = controller;
    setLocating(true);
    setError('');
    try {
      const { longitude, latitude } = await currentDeviceLocation(controller.signal);
      if (!controller.signal.aborted) {
        select(
          'origin',
          { id: 'device', name: '현재 위치', address: '', longitude, latitude },
          'live',
        );
        setActiveField(null);
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : '위치를 확인하지 못했어요.');
    } finally {
      locationRead.current = null;
      if (!controller.signal.aborted) setLocating(false);
    }
  }
  const previouslyCalculated = useRef(false);
  const recalculateSelection = useRef(false);
  const inputKey = JSON.stringify([
    origin,
    destination,
    arrivalAt,
    walkMinutes,
    bufferMinutes,
    selectionRevision,
    originPlace && [originPlace.id, originPlace.longitude, originPlace.latitude],
    destinationPlace && [
      destinationPlace.id,
      destinationPlace.longitude,
      destinationPlace.latitude,
    ],
  ]);
  const selectedOrigin = originLocated && originPlace?.name === origin ? originPlace : null;
  const selectedDestination =
    destinationLocated && destinationPlace?.name === destination ? destinationPlace : null;
  const polling = useRoutePolling(client, inputKey, {
    request(signal) {
      if (
        !selectedOrigin ||
        !selectedDestination ||
        !arrivalAt ||
        walkMinutes === null ||
        bufferMinutes === null
      )
        throw new Error('장소 검색 결과에서 출발지·도착지를 선택하고 도착 시간을 입력해 주세요.');
      return client.route(
        selectedOrigin,
        selectedDestination,
        arrivalAt,
        walkMinutes,
        bufferMinutes,
        signal,
        true,
      );
    },
    apply(next) {
      if (selectedOrigin && selectedDestination)
        onEstimate(next, selectedOrigin, selectedDestination);
    },
  });
  const freshEstimate = polling.value;
  const request = polling.request;
  useEffect(() => {
    if (!recalculateSelection.current) return;
    recalculateSelection.current = false;
    if (
      selectedOrigin &&
      selectedDestination &&
      arrivalAt &&
      walkMinutes !== null &&
      bufferMinutes !== null
    )
      request();
  }, [
    inputKey,
    selectedOrigin,
    selectedDestination,
    arrivalAt,
    walkMinutes,
    bufferMinutes,
    request,
  ]);
  function select(kind: 'origin' | 'destination', place: Place, source: ProviderSource) {
    if (kind === 'origin') {
      recalculateSelection.current = source === 'live';
      setOriginPlace(place);
      onOrigin(place.name);
    } else {
      recalculateSelection.current =
        source === 'live' ||
        (previouslyCalculated.current &&
          (destinationPlace?.id !== place.id ||
            destinationPlace.longitude !== place.longitude ||
            destinationPlace.latitude !== place.latitude));
      setDestinationPlace(place);
      onDestination(place.name);
    }
    onSelectionChanged(kind, place, source);
  }
  function calculate() {
    if (
      !selectedOrigin ||
      !selectedDestination ||
      !arrivalAt ||
      walkMinutes === null ||
      bufferMinutes === null
    ) {
      setError('장소 검색 결과에서 출발지·도착지를 선택하고 도착 시간을 입력해 주세요.');
      return;
    }
    setError('');
    previouslyCalculated.current = true;
    request();
  }
  return (
    <View style={shared.stack}>
      {session && (
        <Button
          title="현재 위치를 출발지로"
          variant="ghost"
          icon="navigation"
          onPress={locateOrigin}
          loading={locating}
        />
      )}
      {(['origin', 'destination'] as const).map((kind) => (
        <PlaceSearchField
          key={kind}
          kind={kind}
          value={kind === 'origin' ? origin : destination}
          error={kind === 'origin' ? originError : destinationError}
          active={activeField === kind}
          onActivate={() => setActiveField(kind)}
          onDismiss={() => setActiveField(null)}
          onChange={kind === 'origin' ? onOrigin : onDestination}
          onSelect={(place, source) => select(kind, place, source)}
        />
      ))}
      <Text style={shared.muted}>
        {session
          ? '주소나 장소명을 두 글자 이상 입력하면 후보가 표시돼요. 직접 입력해서 저장할 수도 있어요.'
          : '출발지와 도착지를 직접 입력해 주세요. 서버에 연결하면 장소를 검색할 수 있어요.'}
      </Text>
      {!session ? (
        <Button
          title="설정에서 로컬 서버 연결"
          onPress={() => router.push('/(tabs)/settings')}
          variant="secondary"
        />
      ) : (
        <>
          {selectedOrigin && <Text style={shared.muted}>선택한 출발지: {selectedOrigin.name}</Text>}
          {selectedDestination && (
            <Text style={shared.muted}>선택한 도착지: {selectedDestination.name}</Text>
          )}
          <Button
            title="서버 경로 시간 적용"
            onPress={calculate}
            loading={polling.loading}
            disabled={!selectedOrigin || !selectedDestination || polling.loading}
            icon="map"
            variant="secondary"
          />
        </>
      )}
      {error || polling.error ? <Notice title={error || polling.error} tone="error" /> : null}
      {freshEstimate && (
        <Notice
          title={`${freshEstimate.source === 'mock' ? '예시 경로' : freshEstimate.traffic_basis === 'forecast' ? '예정 출발 시간대 교통' : '조회 시점 교통'} · ${(freshEstimate.distance_m / 1000).toFixed(1)} km · ${Math.ceil(freshEstimate.duration_s / 60)}분`}
          body={`마지막 계산 ${new Date(freshEstimate.computed_at).toLocaleTimeString('ko-KR')}${polling.error ? '' : freshEstimate.traffic_basis ? ' · 3분마다 갱신해요.' : ' · 이 화면에서 10초 간격으로 갱신해요.'}`}
        />
      )}
    </View>
  );
}

/** Account-scoped result lists and pending requests cannot survive logout or server changes. */
export function CalendarImport(props: React.ComponentProps<typeof CalendarImportContent>) {
  const { url, session } = useBackend();
  return (
    <CalendarImportContent
      key={`${url}:${session?.user.id ?? 'anonymous'}:${session?.expires_at ?? ''}`}
      {...props}
    />
  );
}
export function BackendRouteSearch(props: React.ComponentProps<typeof BackendRouteSearchContent>) {
  const { url, session } = useBackend();
  return (
    <BackendRouteSearchContent
      key={`${url}:${session?.user.id ?? 'anonymous'}:${session?.expires_at ?? ''}`}
      {...props}
    />
  );
}
