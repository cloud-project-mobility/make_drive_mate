import { Text, View } from 'react-native';
import type { AuctionResult, HoldingStatus } from '../services/onbidValuation';
import { shared } from './ui';

const won = (value: number) => value.toLocaleString('ko-KR') + '원';
const horizon = (month: number) => (month === 0 ? '현재' : `${month}개월`);
const labels: Record<HoldingStatus, string> = {
  eligible: '입력한 조건 충족',
  conditional: '참고 범위 하단에서는 조건 재확인',
  unmet: '입력한 조건 미충족',
  non_monotonic: '현재보다 높은 비교값이 나와 시점 제안 유보',
  deferred: '관측 범위를 벗어나 판단 유보',
};

function deferLabel(reason: string) {
  if (reason === 'unreviewed_make_model')
    return '국산 승용 분석 목록에서 제조사와 모델명을 확인할 수 없어요.';
  if (reason === 'unsupported_vehicle_category') return '승용차·SUV·경차 분류를 확인해 주세요.';
  if (reason === 'ambiguous_training_alias')
    return '학습 자료에서 차종 표기가 여러 개로 일치해 판단을 유보했어요.';
  if (reason === 'unseen_model_or_make_model_combination')
    return '같은 제조사·차종 조합의 학습 사례가 없어요.';
  const [code, field] = reason.split(':');
  const labels: Record<string, string> = {
    age_years: '차령',
    odometer_km: '주행거리',
    engine_cc: '배기량',
  };
  if (code === 'outside_same_model_range')
    return `같은 차종에서 관측한 ${labels[field] ?? '입력'} 범위를 벗어났어요.`;
  if (code === 'outside_training_range')
    return `훈련 자료의 ${labels[field] ?? '입력'} 범위를 벗어났어요.`;
  return '입력 조건에서 근거가 충분하지 않아요.';
}

export function HoldingComparison({ evidence }: { evidence: AuctionResult['evidence'] }) {
  const comparison = evidence.holding_comparison;
  return (
    <View style={{ gap: 8 }}>
      {evidence.data_as_of && (
        <Text style={shared.muted}>
          분석 기준일 {evidence.analysis_date} · 모델 자료 마지막 개찰일 {evidence.data_as_of}
        </Text>
      )}
      {evidence.model_version && (
        <Text style={shared.muted}>모델 버전 {evidence.model_version}</Text>
      )}
      {comparison && (
        <Text style={shared.text}>
          {comparison.months === null
            ? comparison.status === 'deferred'
              ? '현재 가격을 유보해 보유 시점도 제안할 수 없어요.'
              : '입력한 조건에 맞는 비교 시점이 없어요.'
            : `조건을 만족하는 가장 늦은 비교 시점은 ${horizon(comparison.months)}예요. ${labels[comparison.status as HoldingStatus]}`}
        </Text>
      )}
      {evidence.defer_reasons.map((reason) => (
        <Text key={reason} style={shared.muted}>
          {deferLabel(reason)}
        </Text>
      ))}
      {evidence.scenarios.map((item) => (
        <View key={item.months} style={{ gap: 3 }}>
          {item.age_years !== undefined && item.odometer_km !== undefined && (
            <Text style={shared.text}>
              {horizon(item.months)} 조건 · 근사 차령 {item.age_years.toFixed(1)}년 · 예상 누적{' '}
              {item.odometer_km.toLocaleString('ko-KR')}km
            </Text>
          )}
          {item.status === 'deferred' ? (
            <Text style={shared.muted}>
              {evidence.status === 'deferred'
                ? '현재 조건부터 유보되어 비교할 수 없어요.'
                : item.defer_reasons?.map(deferLabel).join(' ') ||
                  '이 시점의 가격과 추가 보유 부담을 유보해요.'}
            </Text>
          ) : (
            item.assumed_upkeep_krw !== undefined &&
            item.depreciation_krw !== undefined && (
              <Text style={shared.muted}>
                공매 참고 가격 {won(item.prediction_krw!)} · 참고 범위 {won(item.interval_low_krw!)}{' '}
                ~ {won(item.interval_high_krw!)}
                {'\n'}현재 대비 가치 차이 {won(item.depreciation_krw)} · 누적 유지비{' '}
                {won(item.assumed_upkeep_krw)} · 추가 보유 부담{' '}
                {won(item.assumed_combined_cost_krw!)}
              </Text>
            )
          )}
          {item.holding && (
            <Text style={shared.muted}>
              {labels[item.holding.status]}
              {item.holding.minimum_hold_met === false ? ' · 최소 보유기간 미달' : ''}
              {item.holding.target_sale_met === false ? ' · 목표 매도가 미달' : ''}
              {item.holding.holding_budget_met === false ? ' · 누적 비용 한도 초과' : ''}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}
