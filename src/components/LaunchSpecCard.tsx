import { Text, View } from 'react-native';
import { Link } from 'expo-router';
import { Card, shared } from './ui';
import { VehicleArt } from './VehicleArt';
import { launchVectors, specSummary, type SpecHit } from '../domain/launchSpecs';
import { bundledCatalog } from '../domain/vehicleCatalog';

export default function LaunchSpecCard({ row, topic }: Pick<SpecHit, 'row' | 'topic'>) {
  const catalog = bundledCatalog.find((entry) => entry.id === row.id)!;
  const link = (title: string, url: string) => (
    <Link
      accessibilityRole="link"
      style={[shared.text, { textDecorationLine: 'underline', paddingVertical: 8 }]}
      href={url as `https://${string}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {title} ↗
    </Link>
  );
  return (
    <Card style={shared.stack}>
      <Text accessibilityRole="header" style={shared.heading}>
        현대 {row.model} · {row.year}년형
      </Text>
      <Text style={shared.muted}>{row.trim}</Text>
      {(topic === 'all' || topic === 'photo') && (
        <VehicleArt type={row.powertrain === 'EV' ? 'EV' : 'ICE'} catalogId={row.id} caption={false} />
      )}
      <Text selectable style={shared.text}>
        {specSummary(row, topic)}
      </Text>
      {link('현대자동차 국내 제원 원문', row.source)}
      <View>
        {topic !== 'photo' && <Text style={shared.muted}>{row.photoNote}</Text>}
        {link('사진 원본 · ' + catalog.imageAuthor, launchVectors[row.id].imageOriginal)}
        {link('사진 출처', catalog.imageSourceUrl)}
        {link(catalog.imageLicense, catalog.imageLicenseUrl)}
      </View>
    </Card>
  );
}
