import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { deviceMapPoints } from '../services/kakaoMap';
import type { LivePosition } from '../services/liveLocation';
import NavigationMap from './NavigationMap';
import { Button, shared } from './ui';

export interface LiveLocationMapProps {
  ownPosition: LivePosition | null;
  peerPositions: LivePosition[];
}

export default function LiveLocationMap({ ownPosition, peerPositions }: LiveLocationMapProps) {
  const data = useMemo(
    () => ({
      geometry: [],
      devices: deviceMapPoints(ownPosition, peerPositions),
    }),
    [ownPosition, peerPositions],
  );
  const [open, setOpen] = useState(false);
  if (!data.devices.length)
    return <Text style={shared.muted}>먼저 공유된 기기 위치가 필요해요.</Text>;
  return (
    <View style={shared.stack}>
      <Text style={shared.muted}>지도를 열면 표시할 지역이 지도 제공사인 카카오에 전달돼요.</Text>
      {open && (
        <View style={{ height: 300 }}>
          <NavigationMap data={data} position={null} />
        </View>
      )}
      <Button
        title={open ? '지도 닫기' : '지도 보기'}
        onPress={() => setOpen(!open)}
        variant="secondary"
        icon="map"
      />
    </View>
  );
}
