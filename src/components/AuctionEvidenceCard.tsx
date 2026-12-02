import { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { Button, C, Card, Notice } from './ui';
import type { AuctionEvidence } from '../services/auctionEvidence';

const money = (value: number) =>
  `${(value / 10000).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}만원`;
export function AuctionEvidenceCard({ evidence }: { evidence: AuctionEvidence }) {
  const [expanded, setExpanded] = useState(false);
  const [linkError, setLinkError] = useState('');
  const f = evidence.filters;
  const shown = expanded ? evidence.cases : evidence.cases.slice(0, 8);
  const maximum = Math.max(1, ...evidence.cases.map((row) => row.auction_award_krw));
  return (
    <Card style={s.card}>
      <Text accessibilityRole="header" style={s.title}>
        실제 낙찰 가격 그래프
      </Text>
      <Text style={s.body}>
        내 차 조건과 가까운 온비드 공매 사례예요. 내 차 예상 매도가나 미래 가격이 아니에요.
      </Text>
      <Text style={s.caption}>
        {f.model} · {f.year_min}~{f.year_max}년식 · {f.fuel || '연료 확인 필요'}
      </Text>
      <Text style={s.caption}>
        {Math.round(f.mileage_min).toLocaleString('ko-KR')}~
        {Math.round(f.mileage_max).toLocaleString('ko-KR')}km · {f.from_date}~{f.through_date}
      </Text>
      <Text style={s.caption}>
        검색 결과 {evidence.matched_count}건 · 자료 마지막 낙찰일 {evidence.data_as_of}
      </Text>
      {evidence.status !== 'matched' ? (
        <Notice
          title={
            evidence.status === 'needs_vehicle_details'
              ? '제조사와 실제 연료를 확인해 주세요'
              : '입력 조건에 맞는 낙찰 사례가 없어요'
          }
          body="차량 조건과 유지비 상담은 이어갈 수 있어요. 다른 연료나 연식의 가격을 내 차 가격으로 대신 표시하지 않아요."
        />
      ) : (
        <>
          {evidence.summary && (
            <Text style={s.title}>사례 중앙값 {money(evidence.summary.median_krw)}</Text>
          )}
          {evidence.matched_count < 10 && (
            <Text style={s.caption}>사례가 적어 일반적인 가격 수준으로 판단하기 어려워요.</Text>
          )}
          <View accessibilityLabel="실제 낙찰 사례별 가격, 단위 만원" style={s.chart}>
            {shown.map((row) => (
              <View key={row.source_ref} style={s.case}>
                <View style={s.row}>
                  <Text style={s.body}>{row.event_date}</Text>
                  <Text style={s.value}>{money(row.auction_award_krw)}</Text>
                </View>
                <View
                  style={s.track}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <View style={[s.bar, { width: `${(row.auction_award_krw / maximum) * 100}%` }]} />
                </View>
                <Text style={s.caption}>
                  {row.model} · {row.model_year}년식 · {row.fuel} ·{' '}
                  {row.odometer_km.toLocaleString('ko-KR')}km
                </Text>
              </View>
            ))}
          </View>
          {evidence.cases.length > 8 && (
            <Button
              title={expanded ? '사례 접기' : `최근 사례 ${evidence.cases.length}건 보기`}
              variant="ghost"
              onPress={() => setExpanded(!expanded)}
            />
          )}
        </>
      )}
      <Text style={s.title}>입력한 유지비로 계산</Text>
      {evidence.costs
        .filter((row) => row.months > 0)
        .map((row) => (
          <View key={row.months} style={s.row}>
            <Text style={s.body}>{row.months}개월 누적 유지비</Text>
            <Text style={s.value}>{money(row.assumed_upkeep_krw)}</Text>
          </View>
        ))}
      <Text style={s.caption}>
        사용자가 입력한 금액의 단순 합계예요. 감가상각과 미래 매도가는 포함하지 않아요.
      </Text>
      {evidence.warnings.map((warning) => (
        <Text key={warning} style={s.caption}>
          {warning}
        </Text>
      ))}
      <Button
        title="온비드 공식 데이터 출처"
        variant="ghost"
        icon="external-link"
        onPress={() => {
          setLinkError('');
          void Linking.openURL(evidence.source_url).catch(() =>
            setLinkError('출처 링크를 열지 못했어요.'),
          );
        }}
      />
      {!!linkError && <Text style={s.caption}>{linkError}</Text>}
    </Card>
  );
}
const s = StyleSheet.create({
  card: { gap: 12 },
  title: { color: C.ink, fontSize: 16, fontWeight: '700' },
  body: { color: C.ink, fontSize: 14, lineHeight: 21 },
  caption: { color: C.muted, fontSize: 12, lineHeight: 19 },
  value: { color: C.primary, fontWeight: '700', fontSize: 14 },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
  chart: { gap: 16 },
  case: { gap: 5 },
  track: { height: 10, backgroundColor: '#EDF1F7', borderRadius: 5 },
  bar: { height: 10, backgroundColor: C.primary, borderRadius: 5 },
});
