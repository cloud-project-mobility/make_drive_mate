import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  compareHoldingCosts,
  emptyHoldingInputs,
  type HoldingInputs,
} from '../domain/holdingCosts';
import { Button, C, Field, shared } from './ui';

// Only carry values the user edited in the auction form; its defaults are model assumptions.
export function useEnteredHoldingInputs() {
  const [entered, setEntered] = useState(emptyHoldingInputs);
  const record = (field: string, value: string) => {
    if (field === 'monthlyKm' || field === 'upkeep')
      setEntered((previous) => ({ ...previous, [field]: value }));
  };
  return { entered, record };
}

function HoldingForm({ initial }: { initial: HoldingInputs }) {
  const [inputs, setInputs] = useState(initial);
  const [comparison, setComparison] = useState<ReturnType<typeof compareHoldingCosts> | null>(null);
  const change = (field: keyof HoldingInputs, value: string) => {
    setInputs((previous) => ({ ...previous, [field]: value }));
    setComparison(null);
  };
  const errors = comparison?.ok === false ? comparison.errors : {};
  return (
    <View style={s.stack}>
      <Text style={shared.muted}>
        매달 같은 거리를 달리고 같은 유지비를 쓴다고 가정해요. 차량 가격이나 감가액은 계산에
        포함하지 않아요. 이 계산은 기기에서만 실행돼요.
      </Text>
      <Field
        label="직접 입력 월 예상 주행거리 (km)"
        value={inputs.monthlyKm}
        onChangeText={(value) => change('monthlyKm', value)}
        keyboardType="decimal-pad"
        maxLength={32}
        error={errors.monthlyKm}
      />
      <Field
        label="직접 입력 월 유지비 (만원)"
        hint="유류비·보험료·정비비 등 비교할 항목의 월 합계를 입력하세요."
        value={inputs.upkeep}
        onChangeText={(value) => change('upkeep', value)}
        keyboardType="decimal-pad"
        maxLength={32}
        error={errors.upkeep}
      />
      <Button
        title="보유 기간별 유지비 계산"
        onPress={() => setComparison(compareHoldingCosts(inputs))}
      />
      {comparison?.ok && (
        <View accessibilityLiveRegion="polite" style={s.stack} testID="manual-holding-result">
          <Text accessibilityRole="header" style={shared.heading}>
            직접 입력 기준 보유 비용
          </Text>
          {comparison.rows.map(({ months, distanceKm, costWon }) => (
            <View key={months} style={s.row}>
              <Text style={s.label}>{months === 0 ? '지금 (0개월)' : `${months}개월 후`}</Text>
              <Text style={shared.text}>추가 주행거리 {distanceKm.toLocaleString('ko-KR')}km</Text>
              <Text style={shared.text}>누적 유지비 {costWon.toLocaleString('ko-KR')}원</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function ManualHoldingComparison({ initial }: { initial: HoldingInputs }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={s.stack}>
      <Button
        title={open ? '직접 입력한 유지비 비교 닫기' : '직접 입력한 유지비 비교'}
        variant="secondary"
        onPress={() => setOpen(!open)}
      />
      {open && <HoldingForm key={JSON.stringify(initial)} initial={initial} />}
    </View>
  );
}
const s = StyleSheet.create({
  stack: { gap: 12 },
  row: { borderColor: C.line, borderWidth: 1, borderRadius: 12, padding: 12, gap: 4 },
  label: { color: C.ink, fontWeight: '700', fontSize: 16 },
});
