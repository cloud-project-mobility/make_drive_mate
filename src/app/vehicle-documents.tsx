import { Link } from 'expo-router';
import { Text } from 'react-native';
import { Card, Screen, shared } from '../components/ui';
import LaunchSpecCard from '../components/LaunchSpecCard';
import { registeredDocuments } from '../domain/registeredDocuments';
import { useApp } from '../state/AppProvider';

export default function VehicleDocuments() {
  const { state } = useApp();
  const vehicle = state.vehicles.find((item) => item.id === state.selectedVehicleId);
  const { manuals, specs } = registeredDocuments(vehicle);
  return (
    <Screen title="차량 문서" back>
      <Text style={shared.heading}>{vehicle?.model || '등록한 차량이 없어요'}</Text>
      {manuals.map((manual) => (
        <Card key={manual.document_id} style={shared.stack}>
          <Text accessibilityRole="header" style={shared.heading}>
            {manual.title}
          </Text>
          {!vehicle?.fuel && (
            <Text style={shared.muted}>
              차량 정보에 연료를 입력하면 해당 사양의 설명서 항목을 연결해요.
            </Text>
          )}
          {manual.manual_uri && (
            <Link
              style={[shared.text, { minHeight: 44 }]}
              href={manual.manual_uri as `https://${string}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              취급설명서 PDF 열기 ↗
            </Link>
          )}
          {(vehicle?.fuel || !manual.manual_uri ? manual.sections : []).map((section) => (
            <Link
              key={section.id}
              style={[shared.text, { minHeight: 44 }]}
              href={section.source_uri as `https://${string}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {section.section}
              {section.page ? ' · PDF ' + section.page + '쪽' : ''} ↗
            </Link>
          ))}
        </Card>
      ))}
      {!!vehicle && manuals.length === 0 && (
        <Text style={shared.muted}>등록한 차종·연식·연료에 연결된 취급설명서가 아직 없어요.</Text>
      )}
      {specs.map((hit) => (
        <LaunchSpecCard key={hit.row.id} {...hit} />
      ))}
    </Screen>
  );
}
