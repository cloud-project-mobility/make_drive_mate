import { parseNonNegativeNumber } from './helpers';

export type HoldingInputs = { monthlyKm: string; upkeep: string };
export const emptyHoldingInputs: HoldingInputs = { monthlyKm: '', upkeep: '' };
type Comparison =
  | { ok: false; errors: Partial<HoldingInputs> }
  | { ok: true; rows: { months: number; distanceKm: number; costWon: number }[] };

export function compareHoldingCosts({ monthlyKm, upkeep }: HoldingInputs): Comparison {
  const distance = parseNonNegativeNumber(monthlyKm, '월 예상 주행거리', 100_000);
  const upkeepManwon = parseNonNegativeNumber(upkeep, '월 유지비', 10_000);
  const errors: Partial<HoldingInputs> = {};
  if (!distance.ok) errors.monthlyKm = distance.error;
  else if (/\.\d{3}\d*[1-9]/.test(monthlyKm)) {
    errors.monthlyKm = '주행거리는 0.001km 단위까지 입력해 주세요.';
  }
  if (!upkeepManwon.ok) errors.upkeep = upkeepManwon.error;
  else if (/\.\d{4}\d*[1-9]/.test(upkeep)) {
    errors.upkeep = '월 유지비는 1원(0.0001만원) 단위까지 입력해 주세요.';
  }
  if (!distance.ok || !upkeepManwon.ok || errors.monthlyKm || errors.upkeep)
    return { ok: false, errors };
  const metresPerMonth = Math.round(distance.value * 1000);
  const wonPerMonth = Math.round(upkeepManwon.value * 10_000);
  return {
    ok: true,
    rows: [0, 6, 12].map((months) => ({
      months,
      distanceKm: (months * metresPerMonth) / 1000,
      costWon: months * wonPerMonth,
    })),
  };
}
