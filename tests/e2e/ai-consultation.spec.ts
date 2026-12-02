import { expect, test, type Page } from '@playwright/test';
import { createInitialState } from '../../src/domain/state';

// Entire provider boundary is synthetic. No real login, price inference or GPT call.
const api = 'https://assistant-fixture.example.test';
const vehicleRag = {
  scope: 'public_vehicle',
  status: 'matched',
  method: 'bm25+pgvector-cosine-rrf',
  sources: [
    {
      source_id: 'synthetic_manual_1',
      source_kind: 'official_manual_summary',
      document_title: '합성 K5 공식 자료 검증',
      source_uri: 'https://ownersmanual.kia.com/synthetic-manual.html',
      section: '합성 정비 조건',
      page: 12,
      excerpt: '합성 발췌입니다. 실제 정비 지침이나 권장 주기가 아닙니다.',
      applicability: {
        scope: 'model_specific',
        make: '기아',
        model: 'K5',
        year_from: 2023,
        year_to: 2026,
        fuel_types: ['휘발유'],
      },
    },
  ],
  answer_source_ids: ['synthetic_manual_1'],
};
const assistantResponse = {
  ok: true,
  api_version: 'assistant-v1',
  status: 'answered',
  answer: '공식 자료의 적용 조건을 확인하세요.',
  facts: [],
  valuation: null,
  provider: { returned_model: 'synthetic-provider', status: 'completed' },
  price_generation_by_llm: false,
  vehicle_rag: vehicleRag,
};
const auctionEvidence = {
  schema_version: 'auction-evidence-v1',
  status: 'matched',
  method: 'structured-filter-retrieval',
  price_kind: 'auction_award',
  data_version: 'a'.repeat(64),
  data_as_of: '2026-12-02',
  source_from: '2010-01-04',
  total_records: 100,
  source_url: 'https://www.data.go.kr/data/15157252/openapi.do',
  filters: {
    make: '기아',
    model: 'K5',
    model_year: 2024,
    fuel: '하이브리드',
    year_min: 2022,
    year_max: 2026,
    mileage_min: 0,
    mileage_max: 42000,
    from_date: '2023-12-04',
    through_date: '2026-12-02',
  },
  same_model_archive_count: 10,
  matched_count: 1,
  displayed_count: 1,
  cases: [
    {
      source_ref: 'a'.repeat(24),
      event_date: '2026-11-20',
      make: '기아',
      model: 'K5',
      model_year: 2024,
      odometer_km: 12000,
      fuel: '하이브리드',
      auction_award_krw: 8200000,
    },
  ],
  summary: null,
  monthly: [],
  costs: [{ months: 6, assumed_upkeep_krw: 900000, odometer_km: 18000 }],
  warnings: ['합성 UI 검증 자료이며 실제 낙찰 내역이 아닙니다.'],
};

async function setup(
  page: Page,
  onRequest: (path: string, body: Record<string, unknown>) => unknown,
) {
  const state = createInitialState();
  state.onboarded = true;
  state.vehicles = [
    {
      id: 'synthetic-car',
      name: 'private-nickname',
      model: 'K5 2024',
      catalogId: 'k5-dl3-pe',
      powertrain: 'HYB',
      odometerKm: 12000,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];
  state.vehicles.push({
    id: 'synthetic-other',
    name: '다른 합성 차량',
    model: '쏘나타 2021',
    powertrain: 'HYB',
    odometerKm: 5000,
    createdAt: '2026-01-01T00:00:00Z',
  });
  state.selectedVehicleId = 'synthetic-car';
  state.maintenance = [
    {
      id: 'synthetic-record',
      vehicleId: 'synthetic-car',
      itemId: 'engine-oil',
      odometerKm: 11000,
      performedAt: '2026-10-01T00:00:00Z',
      note: 'private-note',
    },
  ];
  await page.addInitScript(
    ({ saved, server }) => {
      localStorage.setItem('@drivemate/state:v1', JSON.stringify(saved));
      localStorage.setItem('@drivemate/backend-url:v1', server);
    },
    { saved: state, server: api },
  );
  await page.route(`${api}/api/v1/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON() ?? {};
    let json: unknown;
    if (path.endsWith('/auth/login'))
      json = {
        access_token: 'synthetic-session',
        token_type: 'bearer',
        user: { id: 'synthetic-user', email: 'synthetic@example.test' },
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      };
    else if (path.endsWith('/auth/logout')) json = { ok: true };
    else if (path.endsWith('/health')) json = { status: 'ok', provider_mode: 'mock' };
    else json = onRequest(path, body);
    await route.fulfill({
      status: json ? 200 : 404,
      json: json ?? { error: { code: 'test_unavailable', message: '합성 미제공' } },
    });
  });
  await page.goto('/settings');
  await page.getByLabel('DriveMate 계정 이메일', { exact: true }).fill('synthetic@example.test');
  await page.getByLabel('DriveMate 계정 비밀번호', { exact: true }).fill('synthetic-password');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(page.getByText('synthetic@example.test', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'AI 상담', exact: true }).click();
}

test('freeform consultation transmits allowlisted records, renders a real answer contract, and clears on logout', async ({
  page,
}, testInfo) => {
  const calls: Record<string, unknown>[] = [];
  await setup(page, (path, body) => {
    if (!path.endsWith('/assistant/query')) return null;
    calls.push(body);
    return {
      ok: true,
      api_version: 'assistant-v1',
      status: 'answered',
      answer: '기록과 제조사 매뉴얼을 함께 확인해 보세요.',
      facts: [
        {
          id: 'maintenance_engine-oil',
          kind: 'evidence',
          statement: '사용자 기록 기준 엔진오일 교체 기록이 있어요.',
        },
      ],
      valuation: null,
      provider: { returned_model: 'synthetic-provider', status: 'completed' },
      price_generation_by_llm: false,
      vehicle_rag: vehicleRag,
    };
  });
  expect(calls).toHaveLength(0);
  const composer = await page.getByLabel('AI 상담 질문', { exact: true }).boundingBox();
  expect(composer).not.toBeNull();
  expect(composer!.y + composer!.height).toBeLessThan(page.viewportSize()!.height);
  await page.screenshot({ path: testInfo.outputPath('assistant-initial.png'), fullPage: true });
  await page
    .getByLabel('AI 상담 질문', { exact: true })
    .fill('엔진오일 기록을 어떻게 참고하면 좋을까요?');
  await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
  await expect(
    page.getByText('기록과 제조사 매뉴얼을 함께 확인해 보세요.', { exact: true }),
  ).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0])).not.toContain('private-');
  expect(calls[0]).not.toHaveProperty('analysis');
  expect(calls[0].vehicle_identity).toEqual({
    make: '기아',
    model: 'K5',
    model_year: 2024,
    fuel: null,
  });
  await expect(page.getByText(vehicleRag.sources[0].excerpt, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '차량 자료 근거 보기', exact: true }).click();
  await expect(page.getByText(vehicleRag.sources[0].document_title, { exact: true })).toBeVisible();
  await expect(page.getByText('합성 정비 조건 · PDF 12쪽', { exact: true })).toBeVisible();
  await expect(page.getByText(vehicleRag.sources[0].excerpt, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '공식 원문 열기', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: /전송 정보·이용 안내 보기/ }).click();
  await expect(page.getByText(/주소·좌표·메모·일정 제목은 자동 전송하지/)).toBeVisible();
  await expect(page.getByText(/질문 임베딩 비용도 발생할 수 있어요/)).toBeVisible();
  for (const width of [360, 390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth,
        ),
      )
      .toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`assistant-${width}.png`), fullPage: true });
  }
  await page.getByLabel('AI 상담 질문', { exact: true }).fill('로그아웃 전에 입력 중인 합성 질문');
  await page.getByRole('button', { name: '계정 및 설정', exact: true }).click();
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await page.getByRole('tab', { name: 'AI 상담', exact: true }).click();
  await expect(
    page.getByText('기록과 제조사 매뉴얼을 함께 확인해 보세요.', { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'AI에게 보내기', exact: true })).toBeDisabled();
  await expect(page.getByLabel('AI 상담 질문', { exact: true })).toHaveValue('');
  await expect(page.getByText(vehicleRag.sources[0].document_title, { exact: true })).toHaveCount(
    0,
  );
});

test('new consultations isolate answers and restore their own follow-up history', async ({
  page,
}) => {
  const calls: Record<string, unknown>[] = [];
  await setup(page, (path, body) => {
    if (!path.endsWith('/assistant/query')) return null;
    calls.push(body);
    return assistantResponse;
  });
  async function send(question: string) {
    const field = page.getByLabel('AI 상담 질문', { exact: true });
    await field.fill(question);
    await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
    await expect(field).toHaveValue('');
  }
  await send('정비 기록을 비교해 줘');
  await page.getByRole('button', { name: '새 상담', exact: true }).click();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toHaveCount(0);
  await send('출발 시간을 알려줘');
  expect(calls[1]).not.toHaveProperty('history');
  await page.getByRole('button', { name: '상담 목록', exact: true }).click();
  await page
    .getByRole('button', { name: '상담 열기 · 정비 기록을 비교해 줘', exact: true })
    .click();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toBeVisible();
  await send('그 답변을 더 설명해 줘');
  expect(calls[2].history).toEqual([
    { question: '정비 기록을 비교해 줘', answer: assistantResponse.answer },
  ]);
});

test('URL question initially fills the composer without sending or logging in', async ({
  page,
}) => {
  const state = createInitialState();
  state.onboarded = true;
  await page.addInitScript((saved) => {
    localStorage.setItem('@drivemate/state:v1', JSON.stringify(saved));
  }, state);
  let calls = 0;
  await page.route('**/api/v1/assistant/query', async (route) => {
    calls += 1;
    await route.abort();
  });
  const question = '제조사 매뉴얼은 어떻게 참고하나요?';
  await page.goto('/ai?question=' + encodeURIComponent(question));
  await expect(page.getByLabel('AI 상담 질문', { exact: true })).toHaveValue(question);
  await expect(page.getByRole('button', { name: 'AI에게 보내기', exact: true })).toBeDisabled();
  expect(calls).toBe(0);
});

test('actual award graph and GPT explanation work without an ML request and isolate changed vehicles', async ({
  page,
}, testInfo) => {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  await setup(page, (path, body) => {
    calls.push({ path, body });
    if (path.endsWith('/auction/evidence')) return { ok: true, evidence: auctionEvidence };
    if (path.endsWith('/assistant/query'))
      return { ...assistantResponse, auction_evidence: auctionEvidence };
    return null;
  });
  await page.getByRole('button', { name: '차량 조건·유지비 확인', exact: true }).click();
  await page.getByLabel('연료 (미상이면 비움)', { exact: true }).fill('하이브리드');
  await page.getByLabel('월 유지비 (만원)', { exact: true }).fill('15');
  await page.getByRole('button', { name: '차량 분석 시작', exact: true }).click();
  await expect(page.getByText('820만원', { exact: true })).toBeVisible();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toBeVisible();
  expect(calls.some(({ path }) => path.includes('/valuation/'))).toBe(false);
  expect(calls.find(({ path }) => path.endsWith('/assistant/query'))?.body).toMatchObject({
    auction_analysis: { monthly_upkeep_krw: 150000 },
  });
  expect(calls.find(({ path }) => path.endsWith('/assistant/query'))?.body).not.toHaveProperty(
    'analysis',
  );
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath(`auction-graph-${width}.png`),
      fullPage: true,
    });
  }
  await page.getByRole('tab', { name: '홈', exact: true }).click();
  await expect(page.getByTestId('home-auction-summary')).not.toContainText('800');
  await page.getByRole('button', { name: / · 차량 선택$/ }).click();
  await page.getByRole('button', { name: '다른 합성 차량', exact: true }).click();
  await page.getByRole('tab', { name: 'AI 상담', exact: true }).click();
  await expect(page.getByText('820만원', { exact: true })).toHaveCount(0);
});

test('no comparable awards still permits GPT guidance without fabricated prices', async ({
  page,
}) => {
  const empty = {
    ...auctionEvidence,
    status: 'no_match',
    matched_count: 0,
    displayed_count: 0,
    cases: [],
  };
  await setup(page, (path) => {
    if (path.endsWith('/auction/evidence')) return { ok: true, evidence: empty };
    if (path.endsWith('/assistant/query')) return { ...assistantResponse, auction_evidence: empty };
    return null;
  });
  await page.getByRole('button', { name: '차량 조건·유지비 확인', exact: true }).click();
  await page.getByLabel('월 유지비 (만원)', { exact: true }).fill('15');
  await page.getByRole('button', { name: '차량 분석 시작', exact: true }).click();
  await expect(
    page.getByText('입력 조건에 맞는 낙찰 사례가 없어요', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toBeVisible();
  await expect(page.getByText('820만원', { exact: true })).toHaveCount(0);
});

test('a GPT service failure preserves the actual award graph and allows retry', async ({
  page,
}) => {
  await setup(page, (path) =>
    path.endsWith('/auction/evidence') ? { ok: true, evidence: auctionEvidence } : null,
  );
  await page.route(`${api}/api/v1/assistant/query`, (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: 'provider_unavailable', message: '합성 GPT 장애' } },
    }),
  );
  await page.getByRole('button', { name: '차량 조건·유지비 확인', exact: true }).click();
  await page.getByLabel('월 유지비 (만원)', { exact: true }).fill('15');
  await page.getByRole('button', { name: '차량 분석 시작', exact: true }).click();
  await expect(page.getByText('820만원', { exact: true })).toBeVisible();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: '차량 조건·유지비 확인', exact: true }),
  ).toBeEnabled();
  await page.route(`${api}/api/v1/assistant/query`, (route) =>
    route.fulfill({ json: { ...assistantResponse, auction_evidence: auctionEvidence } }),
  );
  await page.getByLabel('AI 상담 질문', { exact: true }).fill('조회한 낙찰 근거를 설명해 주세요.');
  await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toBeVisible();
  await expect(page.getByText('820만원', { exact: true })).toBeVisible();
});

test('opening the upkeep form preserves confirmed inputs for this room only', async ({ page }) => {
  const calls: Record<string, unknown>[] = [];
  await setup(page, (path, body) => {
    if (path.endsWith('/auction/evidence')) return { ok: true, evidence: auctionEvidence };
    if (!path.endsWith('/assistant/query')) return null;
    calls.push(body);
    return {
      ...assistantResponse,
      auction_evidence: body.auction_analysis ? auctionEvidence : null,
    };
  });
  await page.getByRole('button', { name: '차량 조건·유지비 확인', exact: true }).click();
  await page.getByLabel('월 유지비 (만원)', { exact: true }).fill('25');
  await page.getByRole('button', { name: '차량 분석 시작', exact: true }).click();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '유지비를 바꿔 비교하고 싶어요.', exact: true }).click();
  await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toHaveCount(2);
  expect(calls[1].auction_analysis).toMatchObject({ monthly_upkeep_krw: 250000 });
  await page.getByRole('button', { name: '새 상담', exact: true }).click();
  await page.getByLabel('AI 상담 질문', { exact: true }).fill('다음 출발은 언제야?');
  await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toBeVisible();
  expect(calls[2]).not.toHaveProperty('auction_analysis');
});

test('missing, unsupported and unused vehicle material never claims a cited manual', async ({
  page,
}) => {
  const statuses = ['no_match', 'needs_vehicle_details', 'unavailable', 'disabled', 'not_used'];
  const notices = [
    '선택한 차량에 맞는 자료가 없어요. 공식 설명서를 직접 확인해 주세요.',
    '차종·연식을 확인해야 차량 자료를 찾을 수 있어요.',
    '차량 자료 검색을 지금 확인할 수 없어요.',
    '차량 자료 검색이 아직 연결되지 않았어요.',
    '이번 답변에 인용한 제조사 문서는 없어요.',
  ];
  let index = 0;
  await setup(page, (path) =>
    path.endsWith('/assistant/query')
      ? {
          ...assistantResponse,
          vehicle_rag: {
            ...vehicleRag,
            status: statuses[index++],
            sources: [],
            answer_source_ids: [],
            method: null,
          },
        }
      : null,
  );
  for (const notice of notices) {
    await page
      .getByLabel('AI 상담 질문', { exact: true })
      .fill('차량 자료의 적용 범위를 알려 주세요.');
    await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
    await page.getByRole('button', { name: '답변 근거 보기', exact: true }).last().click();
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: '차량 자료 근거 보기', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: '공식 원문 열기', exact: true })).toHaveCount(0);
});

test('vehicle source selection clears on vehicle change and rejects unofficial source URLs', async ({
  page,
}) => {
  let calls = 0;
  await setup(page, (path) => {
    if (!path.endsWith('/assistant/query')) return null;
    calls += 1;
    return calls === 1
      ? assistantResponse
      : {
          ...assistantResponse,
          vehicle_rag: {
            ...vehicleRag,
            sources: [
              {
                ...vehicleRag.sources[0],
                source_uri: 'https://private-project.example.test/manual.pdf',
              },
            ],
          },
        };
  });
  await page.getByLabel('AI 상담 질문', { exact: true }).fill('차량 자료를 확인해 주세요.');
  await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
  await page.getByRole('button', { name: '차량 자료 근거 보기', exact: true }).click();
  await expect(page.getByText(vehicleRag.sources[0].document_title, { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '홈', exact: true }).click();
  await page.getByRole('button', { name: / · 차량 선택$/ }).click();
  await page.getByRole('button', { name: '다른 합성 차량', exact: true }).click();
  await page.getByRole('tab', { name: 'AI 상담', exact: true }).click();
  await expect(page.getByText(vehicleRag.sources[0].document_title, { exact: true })).toHaveCount(
    0,
  );
  await page.getByLabel('AI 상담 질문', { exact: true }).fill('다른 차량 자료를 확인해 주세요.');
  await page.getByRole('button', { name: 'AI에게 보내기', exact: true }).click();
  await expect(
    page.getByText('AI 답변을 근거와 대조하지 못했어요.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '공식 원문 열기', exact: true })).toHaveCount(0);
  await expect(page.getByText(assistantResponse.answer, { exact: true })).toHaveCount(0);
});
