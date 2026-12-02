import { rememberCalendarDestination } from '../services/calendarDestination';
import { useCallback, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Button, Card, C, shared } from '../components/ui';
import { useBackend } from '../state/BackendProvider';
import { backendMessage, type CalendarEvent } from '../services/backend';
import type { TripPlan } from '../domain/types';
import { localDateValue, timeLabel } from './tripParts';

export default function WeekPlanner({ plans }: { plans: TripPlan[] }) {
  const { session, client } = useBackend();
  const [start, setStart] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  });
  function day(base: Date, n: number) {
    const d = new Date(base);
    d.setDate(d.getDate() + n);
    return d;
  }
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => day(start, i)), [start]);
  const [reload, setReload] = useState(0);
  const [read, setRead] = useState<{
    key: string;
    events: CalendarEvent[];
    error?: string;
    mock?: boolean;
  }>();
  const google = session?.user.auth_provider === 'google';
  const key = [session?.user.id, start.getTime(), reload].join('/');
  useFocusEffect(
    useCallback(() => {
      if (!google) return;
      const controller = new AbortController();
      void client
        .calendar(
          { start: start.toISOString(), end: day(start, 7).toISOString() },
          controller.signal,
        )
        .then((result) => {
          if (!controller.signal.aborted)
            setRead({ key, events: result.events, mock: result.source === 'mock' });
        })
        .catch((cause) => {
          if (!controller.signal.aborted)
            setRead({ key, events: [], error: backendMessage(cause) });
        });
      return () => controller.abort();
    }, [client, google, key, start]),
  );
  const current = google && read?.key === key ? read : undefined;
  const dateLabel = (d: Date) => d.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
  return (
    <Card style={shared.stack}>
      <Text accessibilityRole="header" style={shared.heading}>
        주간 이동 계획표
      </Text>
      <View style={shared.between}>
        <Button title="이전 주" variant="ghost" onPress={() => setStart(day(start, -7))} />
        <Text style={shared.text}>
          {dateLabel(start)} – {dateLabel(days[6])}
        </Text>
        <Button title="다음 주" variant="ghost" onPress={() => setStart(day(start, 7))} />
      </View>
      {days.map((d, i) => {
        const iso = localDateValue(d),
          nextDay = day(d, 1);
        const items = [
          ...plans
            .filter((p) => p.eventAt && localDateValue(new Date(p.eventAt)) === iso)
            .map((p) => ({
              id: 'plan/' + p.id,
              order: p.eventAt!,
              label: timeLabel(p.eventAt!) + ' · ' + (p.eventTitle || p.destination),
              detail: '이동 계획',
              planId: p.id,
              location: null,
            })),
          ...(current?.events ?? [])
            .filter((e) =>
              e.all_day
                ? !!e.start_date &&
                  e.start_date <= iso &&
                  (e.end_date ? iso < e.end_date : iso === e.start_date)
                : !!e.start_at &&
                  Date.parse(e.start_at) < +nextDay &&
                  (e.end_at ? Date.parse(e.end_at) > +d : Date.parse(e.start_at) >= +d),
            )
            .map((e) => ({
              id: 'event/' + e.id,
              order: e.all_day ? '' : e.start_at!,
              label:
                (e.all_day
                  ? '종일'
                  : Date.parse(e.start_at!) < +d
                    ? '계속'
                    : timeLabel(e.start_at!)) +
                ' · ' +
                e.title,
              detail:
                (current?.mock ? '예시 일정' : 'Google 캘린더') +
                (e.location ? ' · ' + e.location : ''),
              planId: '',
              location: e.location?.trim() || null,
            })),
        ].sort((a, b) => a.order.localeCompare(b.order));
        return (
          <View
            key={iso}
            style={{
              flexDirection: 'row',
              gap: 14,
              borderTopWidth: i ? 1 : 0,
              borderColor: C.line,
              paddingTop: 8,
            }}
          >
            <Text style={[shared.text, { minWidth: 76, fontWeight: '700' }]}>
              {d.toLocaleDateString('ko-KR', {
                month: 'numeric',
                day: 'numeric',
                weekday: 'short',
              })}
            </Text>
            <View style={{ flex: 1, gap: 5 }}>
              {items.length ? (
                items.map((row) => (
                  <View key={row.id}>
                    <Text
                      style={shared.text}
                      accessibilityRole={row.planId ? 'link' : undefined}
                      onPress={
                        row.planId
                          ? () => router.push({ pathname: '/route', params: { id: row.planId } })
                          : undefined
                      }
                    >
                      {row.label}
                    </Text>
                    <Text style={shared.muted}>{row.detail}</Text>
                    {row.location && session && (
                      <Button
                        title="일정 장소로 길안내"
                        variant="ghost"
                        icon="navigation"
                        onPress={() => {
                          const event = rememberCalendarDestination(
                            client,
                            session.user.id,
                            row.location!,
                          );
                          router.push({ pathname: '/route', params: { mode: 'direct', event } });
                        }}
                      />
                    )}
                  </View>
                ))
              ) : (
                <Text style={shared.muted}>—</Text>
              )}
            </View>
          </View>
        );
      })}
      {google && !current && <Text style={shared.muted}>Google 일정을 확인하고 있어요…</Text>}
      {!!current?.error && (
        <>
          <Text style={shared.muted}>{current.error}</Text>
          <Button
            title="캘린더 다시 확인"
            variant="secondary"
            onPress={() => setReload((n) => n + 1)}
          />
          <Button
            title="캘린더 연결 설정"
            variant="ghost"
            onPress={() => router.push('/settings')}
          />
        </>
      )}
    </Card>
  );
}
