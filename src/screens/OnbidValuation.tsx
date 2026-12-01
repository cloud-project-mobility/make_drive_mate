import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, C, Card, Field, Notice, shared } from '../components/ui';
import type { Vehicle } from '../domain/types';
import {
  createAuctionDraft,
  auctionInputFromDraft,
  type AuctionDraft,
} from '../domain/aiConsultation';
import { useAuctionValuation } from '../services/useAuctionValuation';
import { isTemplateFallback } from '../services/onbidValuation';
import { HoldingComparison } from '../components/HoldingComparison';
import {
  ManualHoldingComparison,
  useEnteredHoldingInputs,
} from '../components/ManualHoldingComparison';
import { useBackend } from '../state/BackendProvider';

const money = (won: number) => (won / 10_000).toLocaleString('ko-KR', { maximumFractionDigits: 1 });
function ValuationContent({ vehicle }: { vehicle: Vehicle }) {
  const { session } = useBackend();
  const valuation = useAuctionValuation(vehicle);
  const holdingInputs = useEnteredHoldingInputs();
  const [draft, setDraft] = useState(() => ({
    ...createAuctionDraft(vehicle),
    category: '승용차',
    upkeep: '15',
  }));
  const [include24, setInclude24] = useState(false);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const result = valuation.cached?.result;
  const busy = valuation.busy;
  const update = (key: keyof AuctionDraft, value: string) => {
    holdingInputs.record(key, value);
    setDraft((previous) => ({ ...previous, [key]: value }));
    setError('');
    valuation.forget();
  };
  async function analyze(useLlm: boolean) {
    try {
      const input = auctionInputFromDraft(draft);
      if (include24) input.months.push(24);
      setError('');
      await valuation.analyze(input, useLlm);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '차량 조건을 확인해 주세요.');
    }
  }
  return (
    <Card style={s.card}>
      <Text accessibilityRole="header" style={s.title}>
        공매 데이터로 차량 분석
      </Text>
      <Text style={shared.muted}>
        온비드 실제 낙찰 자료로 현재 조건과 6·12개월 보유 조건을 비교해요. 소비자 시세와는 다르며,
        미래 시장 가격을 보장하지 않아요.
      </Text>
      {!session ? (
        <Notice
          title="공매 가격 분석에는 서버 로그인이 필요해요"
          body="직접 입력한 유지비는 로그인 없이 비교할 수 있어요."
        />
      ) : (
        <Button
          title={showForm ? '차량 분석 입력 접기' : '공매 차량 분석 열기'}
          variant="secondary"
          onPress={() => setShowForm(!showForm)}
        />
      )}
      {session && showForm && (
        <View style={s.stack}>
          <Text style={shared.muted}>
            등록 정보: {vehicle.model}. 제조사·차종·연료는 실제 차량 정보를 확인해 입력해 주세요.
            이름이 학습 자료와 다르면 분석을 보류할 수 있어요.
          </Text>
          <View style={s.fields}>
            <View style={s.column}>
              <Field
                label="공매 분석 제조사 (선택)"
                value={draft.make}
                onChangeText={(v) => update('make', v)}
                placeholder="현대"
              />
              <Field
                label="공매 분석 차종"
                value={draft.model}
                onChangeText={(v) => update('model', v)}
                placeholder="아반떼"
              />
              <Field
                label="공매 분석 연식"
                value={draft.year}
                onChangeText={(v) => update('year', v)}
                keyboardType="numeric"
              />
              <Field
                label="공매 분석 주행거리 (km)"
                value={draft.mileage}
                onChangeText={(v) => update('mileage', v)}
                keyboardType="numeric"
              />
            </View>
            <View style={s.column}>
              <Field
                label="연료 (선택)"
                value={draft.fuel}
                onChangeText={(v) => update('fuel', v)}
                placeholder="휘발유 / 경유 / LPG"
              />
              <Field
                label="차량 분류"
                value={draft.category}
                onChangeText={(v) => update('category', v)}
                placeholder="승용차 / SUV / 경차"
              />
              <Field
                label="배기량 (cc, 선택)"
                value={draft.engine}
                onChangeText={(v) => update('engine', v)}
                keyboardType="numeric"
              />
              <Field
                label="공매 분석 월 주행거리 (km)"
                value={draft.monthlyKm}
                onChangeText={(v) => update('monthlyKm', v)}
                keyboardType="numeric"
              />
              <Field
                label="공매 분석 월 유지비 (만원)"
                value={draft.upkeep}
                onChangeText={(v) => update('upkeep', v)}
                keyboardType="numeric"
              />
            </View>
          </View>
          <Text style={shared.muted}>
            월 유지비는 보험·세금·정비 중 사용자가 포함한 금액이에요. 정비 기록을 자동으로 더하지
            않아요.
          </Text>
          <Field
            label="최소 보유기간 (개월, 선택)"
            value={draft.minimumHold}
            onChangeText={(v) => update('minimumHold', v)}
            keyboardType="numeric"
          />
          <Field
            label="목표 매도가 (만원, 선택)"
            value={draft.targetSale}
            onChangeText={(v) => update('targetSale', v)}
            keyboardType="numeric"
          />
          <Field
            label="누적 비용 한도 (만원, 선택)"
            hint="현재 대비 가치 차이와 누적 유지비를 합한 한도예요."
            value={draft.holdingBudget}
            onChangeText={(v) => update('holdingBudget', v)}
            keyboardType="numeric"
          />
          <Button
            title={include24 ? '24개월 비교 제외' : '24개월 비교 추가'}
            variant="ghost"
            onPress={() => {
              setInclude24(!include24);
              valuation.forget();
            }}
          />
          <Button title="학습 모델로 비교" loading={busy} onPress={() => void analyze(false)} />
          <Button
            title="GPT 근거 설명과 함께 비교"
            variant="secondary"
            disabled={busy}
            onPress={() => void analyze(true)}
          />
          <Text style={shared.muted}>
            GPT는 검증된 가격·사례·한계 중 설명할 근거를 선택해요. 새 가격을 만들지 않으며, 이
            버튼은 API 사용료가 발생해요.
          </Text>
        </View>
      )}
      {!!(error || valuation.error) && (
        <Notice title="분석을 완료하지 못했어요" body={error || valuation.error} tone="error" />
      )}
      <ManualHoldingComparison initial={holdingInputs.entered} />
      {result && (
        <Text style={shared.muted}>
          이 분석 결과는 현재 세션에서 30분 동안 볼 수 있어요. 이후에는 다시 분석해 주세요.
        </Text>
      )}
      {result && (
        <View style={s.stack} testID="onbid-result">
          <Text style={s.title}>
            {result.evidence.status === 'deferred'
              ? '근거가 부족해 가격 제시를 보류해요'
              : `예상 공매 낙찰가 ${money(result.evidence.prediction_krw!)}만원`}
          </Text>
          {result.evidence.status !== 'deferred' && (
            <Text style={shared.muted}>
              참고 범위 {money(result.evidence.interval_low_krw!)} ~{' '}
              {money(result.evidence.interval_high_krw!)}만원
            </Text>
          )}
          <Text style={shared.muted}>
            전체 시험 평균 오차 {money(result.evidence.test_mae_krw)}만원 · 참고 구간 포함률{' '}
            {result.evidence.test_interval_coverage_pct.toFixed(1)}%
          </Text>
          {result.evidence.scenarios
            .filter((item) => item.age_years === undefined)
            .map((scenario) => (
              <View key={scenario.months} style={s.scenario}>
                <Text style={s.label}>
                  {scenario.months === 0 ? '현재 조건' : `${scenario.months}개월 보유 가정`}
                </Text>
                <Text style={s.label}>
                  {scenario.prediction_krw === undefined
                    ? '범위를 벗어나 보류'
                    : `${money(scenario.prediction_krw)}만원`}
                </Text>
                {scenario.assumed_combined_cost_krw !== undefined && (
                  <Text style={shared.muted}>
                    가정 감가 + 유지비 {money(scenario.assumed_combined_cost_krw)}만원
                  </Text>
                )}
              </View>
            ))}
          <HoldingComparison evidence={result.evidence} />
          {result.explanation.mode === 'template' &&
            (['not_configured', 'call_or_validation_failed'].includes(
              result.evidence.llm_status ?? '',
            ) ||
              isTemplateFallback(result.explanation.fallback_reason)) && (
              <Text style={shared.muted}>
                GPT 설명을 사용할 수 없어 서버의 기본 근거를 표시해요.
              </Text>
            )}
          <Text style={s.label}>
            {result.explanation.mode === 'llm_selected_verified_facts'
              ? 'GPT가 선택한 근거 설명'
              : '검증된 근거 요약'}
          </Text>
          <Text style={s.explanation}>{result.explanation.text}</Text>
        </View>
      )}
    </Card>
  );
}
export default function OnbidValuation({ vehicle }: { vehicle: Vehicle }) {
  const { url, session } = useBackend();
  return (
    <ValuationContent
      key={JSON.stringify([url, session?.user.id, session?.expires_at, vehicle])}
      vehicle={vehicle}
    />
  );
}
const s = StyleSheet.create({
  card: { gap: 14 },
  stack: { gap: 12 },
  title: { color: C.ink, fontSize: 20, fontWeight: '800' },
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  column: { flex: 1, minWidth: 220, gap: 12 },
  label: { color: C.ink, fontSize: 15, fontWeight: '700' },
  explanation: { color: C.ink, fontSize: 14, lineHeight: 23 },
  scenario: { borderColor: C.line, borderWidth: 1, padding: 14, borderRadius: 12, gap: 6 },
});
