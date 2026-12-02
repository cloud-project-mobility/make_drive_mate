import { useState } from 'react';
import { Text } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Field, Screen, shared } from '../components/ui';
import LaunchSpecCard from '../components/LaunchSpecCard';
import { searchLaunchSpecs } from '../domain/launchSpecs';

export default function VehicleSpecifications() {
  const params = useLocalSearchParams<{ q?: string }>();
  const [query, setQuery] = useState(typeof params.q === 'string' ? params.q.slice(0, 120) : '');
  const hits = searchLaunchSpecs(query);
  return (
    <Screen title="차량 제원 검색" back>
      <Field
        label="차종·연식·제원 검색"
        value={query}
        onChangeText={setQuery}
        placeholder="예: 2022 아이오닉 6 배터리 용량"
        maxLength={120}
      />
      {hits.map((hit) => (
        <LaunchSpecCard key={hit.row.id} {...hit} />
      ))}
      {!hits.length && (
        <Text style={shared.muted}>
          이 조건으로 확인한 출시 제원이 없어요. 아이오닉 5는 2021년, 아이오닉 6는 2022년 국내
          자료를 제공합니다.
        </Text>
      )}
    </Screen>
  );
}
