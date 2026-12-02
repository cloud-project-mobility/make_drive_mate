import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { C, Field, Icon, shared } from '../components/ui';
import { backendMessage, type Place, type ProviderSource } from '../services/backend';
import { useBackend } from '../state/BackendProvider';

type Search = { query: string; immediate: boolean };
type Matches = { source: ProviderSource; places: Place[] };

export function PlaceSearchField({
  kind,
  initialQuery,
  selectExact = false,
  value,
  error,
  active,
  onActivate,
  onDismiss,
  onChange,
  onSelect,
}: {
  kind: 'origin' | 'destination';
  initialQuery?: string;
  selectExact?: boolean;
  value: string;
  error?: string;
  active: boolean;
  onActivate: () => void;
  onDismiss: () => void;
  onChange: (value: string) => void;
  onSelect: (place: Place, source: ProviderSource) => void;
}) {
  const label = kind === 'origin' ? '출발지' : '도착지';
  const { client, session } = useBackend();
  const [search, setSearch] = useState<Search | null>(() =>
    initialQuery?.trim() ? { query: initialQuery.trim(), immediate: true } : null,
  );
  const [response, setResponse] = useState<{
    search: Search;
    matches?: Matches;
    error?: string;
  } | null>(null);
  const current =
    active && session && search?.query === value.trim() && search.query.length >= 2 ? search : null;
  const result = response?.search === current ? response : null;
  const matches = result?.matches;
  let status = result?.error ?? '장소를 찾고 있어요…';
  if (matches) {
    status = matches.source === 'mock' ? '예시 장소 검색 결과' : '카카오 장소 검색 결과';
    if (!matches.places.length) status = '검색 결과가 없어요. 장소 이름을 확인해 주세요.';
  }

  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        try {
          const matches = await client.places(current.query, controller.signal);
          if (!controller.signal.aborted) setResponse({ search: current, matches });
        } catch (cause) {
          if (!controller.signal.aborted)
            setResponse({ search: current, error: backendMessage(cause) });
        }
      },
      current.immediate ? 0 : 350,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, current]);

  const applied = useRef<Matches | null>(null);
  useEffect(() => {
    if (
      !selectExact ||
      !matches ||
      matches === applied.current ||
      matches.places.length !== 1 ||
      current?.query !== initialQuery?.trim()
    )
      return;
    const place = matches.places[0];
    if (![place.name, place.address].some((label) => label?.trim() === current?.query)) return;
    applied.current = matches;
    onSelect(place, matches.source);
    onDismiss();
  }, [current, initialQuery, matches, onDismiss, onSelect, selectExact]);

  function start(text: string, immediate = false) {
    onActivate();
    setSearch({ query: text.trim(), immediate });
  }
  return (
    <View style={s.container}>
      <View style={s.line}>
        <View style={s.input}>
          <Field
            label={label}
            value={value}
            error={error}
            maxLength={160}
            testID={`plan-${kind}`}
            autoComplete="off"
            returnKeyType="search"
            placeholder={
              kind === 'origin' ? '예: 서울역, 한강대로 405' : '예: 강남역, 테헤란로 152'
            }
            onFocus={() => start(value)}
            onChangeText={(text) => {
              onChange(text);
              start(text);
            }}
            onKeyPress={({ nativeEvent }) => {
              if (nativeEvent.key === 'Escape') onDismiss();
            }}
            onSubmitEditing={() => start(value, true)}
          />
        </View>
        {session && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${label} 검색`}
            disabled={value.trim().length < 2}
            accessibilityState={{ disabled: value.trim().length < 2 }}
            onPress={() => start(value, true)}
            style={s.searchButton}
          >
            <Icon name="search" color={value.trim().length >= 2 ? C.primary : C.muted} />
          </Pressable>
        )}
      </View>
      {current && (
        <View style={s.panel}>
          <View style={s.header}>
            <Text accessibilityLiveRegion="polite" style={[shared.muted, s.input]}>
              {status}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${label} 검색 결과 닫기`}
              onPress={onDismiss}
              style={s.close}
            >
              <Icon name="x" size={17} color={C.muted} />
            </Pressable>
          </View>
          {matches?.places.slice(0, 5).map((place) => (
            <Pressable
              key={place.id}
              accessibilityRole="button"
              accessibilityLabel={`${label}로 ${place.name} 선택`}
              accessibilityHint={place.address}
              onPress={() => {
                onSelect(place, matches.source);
                onDismiss();
              }}
              style={({ pressed }) => [s.option, pressed && s.pressed]}
            >
              <Icon name="map-pin" size={17} color={C.primary} />
              <View style={s.input}>
                <Text style={shared.text}>{place.name}</Text>
                {!!place.address && place.address !== place.name && (
                  <Text style={shared.muted}>{place.address}</Text>
                )}
              </View>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  container: { gap: 5 },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, minWidth: 0 },
  searchButton: {
    width: 46,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: C.mint,
  },
  panel: { borderWidth: 1, borderColor: C.line, borderRadius: 12, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', paddingLeft: 12 },
  close: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  option: {
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderColor: C.line,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  pressed: { backgroundColor: C.mint },
});
