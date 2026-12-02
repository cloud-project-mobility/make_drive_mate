import rows from '../../assets/vehicles/hyundai-launch-specs.json';
import index from '../../assets/vehicles/launch-vectors.json';
import type { ConsultationVehicleIdentity } from './aiConsultation';

export type LaunchSpec = (typeof rows)[number];
type Topic = keyof typeof index.prompts;
type Evidence = Record<Topic, number[]> & { imageOriginal: string };
export const launchVectors: Record<string, Evidence> = index.vehicles;
export const launchSpecs = rows;
const topics: Record<Topic, RegExp> = {
  dimensions: /전장|전폭|전고|길이|너비|폭|높이|축간|휠베이스|크기|dimensions|wheelbase|length/i,
  power: /배터리|용량|출력|모터|배기량|연료|엔진|마력|\bcc\b|battery|power|kwh|kw/i,
  photo: /사진|외관|이미지|photo|image/i,
};
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s,·]/g, '');
export function isSpecQuestion(query: string) {
  return (
    /제원|배기량|엔진\s*출력|마력|사진|전장|전폭|전고|휠베이스|축간거리|배터리\s*용량|모터\s*출력|최고\s*출력|차체\s*(크기|길이)/i.test(
      query,
    ) &&
    !/정비|수리|교체|고장|사고|화재|경고|긴급|발진|응급|브레이크|이상|손상|열화|가격|시세|비용|매도|유지비|추천/.test(
      query,
    )
  );
}

export type SpecHit = { row: LaunchSpec; topic: Topic | 'all'; score: number };
export function searchLaunchSpecs(raw: string, owner?: ConsultationVehicleIdentity): SpecHit[] {
  const query = normalize(raw);
  const words = raw.normalize('NFKC').toLowerCase().replace(/,/g, '');
  const years = new Set(words.match(/(?:19|20)\d{2}(?!\d|\s*(?:mm|kwh|kw|cc|ps))/g) ?? []);
  const names = rows.filter((row) =>
    [row.model, row.english].some((name) => query.includes(normalize(name))),
  );
  const desired = (Object.keys(topics) as Topic[]).filter((t) => topics[t].test(raw));
  const numeric = [...words.matchAll(/(\d+(?:\.\d+)?)\s*(mm|kwh|kw|cc|ps)/g)];
  const general = names.length > 0 || /제원|사양|현대|hyundai|아이오닉|ioniq|전기차/.test(query);
  if (query && !general && !desired.length && !years.size && !numeric.length) return [];
  if (
    /awd|4wd|사륜|전륜|퍼포먼스|아이오닉[56]n|ioniq[56]n|익스클루시브|프레스티지|캘리그래피|기아|테슬라|하이브리드|디젤|경유|lpg|lpi|터보|스포츠|그랜저|코나|투싼/.test(
      query,
    )
  )
    return [];
  return rows
    .flatMap((row): SpecHit[] => {
      if (names.length && !names.includes(row)) return [];
      if (years.size && !years.has(String(row.year))) return [];
      if (
        owner &&
        (normalize(owner.make ?? '').replace('자동차', '') !== '현대' ||
          owner.model_year !== row.year ||
          ![row.model, row.english].some(
            (name) => normalize(name) === normalize(owner.model ?? ''),
          ))
      )
        return [];
      if (
        owner?.fuel &&
        !(
          row.powertrain === 'EV' ? /^(전기|전기차|ev)$/i : /^(휘발유|가솔린|gasoline|petrol)$/i
        ).test(owner.fuel.trim())
      )
        return [];
      if (
        (/배기량|가솔린|휘발유|내연기관/.test(query) && row.powertrain !== 'ICE') ||
        (/배터리용량|전기차|모터출력/.test(query) && row.powertrain !== 'EV')
      )
        return [];
      if (/(?:롱레인지|longrange|2wd|후륜|18인치)/.test(query) && row.id !== 'ioniq6-ce-2022')
        return [];
      if (
        [...query.matchAll(/(\d+)인치/g)].some((m) => m[1] !== '18' || row.id !== 'ioniq6-ce-2022')
      )
        return [];
      if (/(스탠다드|standard)/.test(query)) return []; // Source does not identify this trim.
      for (const [, number, unit] of numeric) {
        const values =
          unit === 'mm'
            ? [row.length, row.width, row.height, row.wheelbase]
            : unit === 'kwh'
              ? [row.battery]
              : unit === 'cc'
                ? [row.displacementCc]
                : unit === 'ps'
                  ? [row.powerPs]
                  : [row.power];
        if (!values.includes(Number(number))) return [];
      }
      const evidence = launchVectors[row.id];
      const scores = desired
        .map((topic) => ({
          topic,
          score: evidence[topic].reduce((sum, v, i) => sum + v * index.prompts[topic][i], 0),
        }))
        .sort((a, b) => b.score - a.score);
      return [
        { row, topic: scores.length === 1 ? scores[0].topic : 'all', score: scores[0]?.score ?? 0 },
      ];
    })
    .sort((a, b) => b.score - a.score || a.row.year - b.row.year);
}

export function specSummary(row: LaunchSpec, topic: SpecHit['topic'] = 'all') {
  const parts: string[] = [];
  if (topic === 'all' || topic === 'dimensions') {
    const mm = (value: number) => value.toLocaleString('ko-KR') + ' mm';
    parts.push(
      '전장 ' +
        mm(row.length) +
        ' · 전폭 ' +
        mm(row.width) +
        ' · 전고 ' +
        mm(row.height) +
        ' · 축간거리 ' +
        mm(row.wheelbase),
    );
  }
  if (topic === 'all' || topic === 'power')
    parts.push(
      row.displacementCc != null
        ? row.fuel +
            ' · 배기량 ' +
            row.displacementCc.toLocaleString('ko-KR') +
            ' cc · 최고출력 ' +
            row.powerPs +
            ' PS'
        : '배터리 ' + row.battery + ' kWh · 최고출력 ' + row.power + ' kW',
    );
  if (topic === 'photo') parts.push(row.photoNote);
  return parts.join('\n');
}
