import { expect, test, type Page } from '@playwright/test';

const backendUrl = process.env.DRIVEMATE_BACKEND_URL;
test.skip(!backendUrl, 'Use npm run test:integrated with the key-free Spring backend.');

async function expectNoHorizontalOverflow(page: Page) {
  // React Native applies useWindowDimensions after the browser resize event.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
}

// These are synthetic UI-contract fixtures, never performance or price evidence.
const analytics = {
  schema_version: 'drivemate-cycle-v1',
  run_id: 'synthetic-ui-test',
  status: 'completed',
  generated_at: '2026-11-04T00:00:00Z',
  price_kind: 'auction_award',
  production_promoted: false,
  source: {
    mode: 'reuse',
    date_start: '2025-11-04',
    date_end: '2026-11-03',
    api_calls_this_run: 0,
    original_collection_calls: 1,
  },
  quality: {
    raw_rows: 100,
    passenger_rows: 80,
    clean_rows: 60,
    excluded_rows: 40,
    usable_percent_of_passenger: 75,
    missing_rates: { make: 25, fuel: 12.5 },
    exclusion_reason_counts: { non_passenger_category: 20 },
    exact_duplicate_rows: 0,
    repeated_vehicle_groups: 2,
  },
  model: {
    selected_model: 'random_forest_log',
    test_metrics: { rows: 20, mae_manwon: 240, wape_pct: 40 },
    service_support_audit: {
      test_rows: 20,
      supported_rows: 15,
      deferred_rows: 5,
      supported_percent: 75,
      supported_test_metrics: { mae_manwon: 130 },
    },
    split_counts: { train: 20, validation: 10, calibration: 10, test: 20 },
  },
  charts: {
    price_histogram: [{ label: '100~200만원', count: 20 }],
    top_models: [{ label: '예시 차종', count: 10 }],
    monthly_counts: [{ label: '2026-10', count: 10 }],
    category_counts: [{ label: '승용차', count: 80 }],
    model_comparison: [
      { label: 'extra_trees_log', mae_manwon: 190 },
      { label: 'random_forest_log', mae_manwon: 180 },
    ],
    absolute_error_histogram: [{ label: '50만원 미만', count: 10 }],
  },
};
const auction = {
  ok: true,
  evidence: {
    status: 'supported_exploratory',
    price_kind: 'auction_award',
    selected_model: 'random_forest_log',
    training_same_model_count: 50,
    test_mae_krw: 2400000,
    test_interval_coverage_pct: 75,
    defer_reasons: [],
    limitations: ['합성 UI 테스트 응답'],
    warnings: [],
    prediction_krw: 8000000,
    interval_low_krw: 6000000,
    interval_high_krw: 10000000,
    scenarios: [
      {
        months: 6,
        status: 'conditional_scenario',
        prediction_krw: 7500000,
        interval_low_krw: 5500000,
        interval_high_krw: 9500000,
        assumed_combined_cost_krw: 1400000,
      },
    ],
  },
  explanation: {
    mode: 'template',
    text: '합성 테스트 근거: 시장 조건을 고정한 비교예요.',
    price_generation_by_llm: false,
  },
};

async function login(page: Page, destination: 'analysis' | 'documents' = 'analysis') {
  await page.goto('/');
  await page.getByRole('button', { name: '예시 차량으로 둘러보기', exact: true }).click();
  // Open the archived route before authenticating: local password sessions are memory-only.
  await page.goto('/analysis');
  await page.getByRole('button', { name: '분석 자료 보기', exact: true }).click();
  await page
    .getByRole('button', { name: '문서 검색을 위해 로그인 설정 열기', exact: true })
    .click();
  await page.getByRole('button', { name: '서버 설정 펼치기', exact: true }).click();
  await page.getByRole('textbox', { name: '백엔드 서버 주소', exact: true }).fill(backendUrl!);
  await page.getByRole('button', { name: '서버 연결 확인', exact: true }).click();
  await expect(page.getByText('서버 연결됨 · 외부 데이터는 예시', { exact: true })).toBeVisible();
  const email = `onbid-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
  await page.getByRole('textbox', { name: '테스트 계정 이메일', exact: true }).fill(email);
  await page.getByLabel('테스트 계정 비밀번호', { exact: true }).fill('synthetic-ui-test-password');
  await page.getByRole('button', { name: '회원가입으로 전환', exact: true }).click();
  await page.getByRole('button', { name: '로컬 테스트 계정 만들기', exact: true }).click();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '뒤로', exact: true }).click();
  if (destination === 'analysis')
    await page.getByRole('button', { name: '뒤로', exact: true }).click();
}

test('analytics shows whole-test and supported-subset errors together and clears on logout', async ({
  page,
}) => {
  await page.route('**/api/v1/analytics/latest', async (route) => {
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    await route.fulfill({ json: analytics });
  });
  await page.route('**/api/v1/analytics/freshness', (route) =>
    route.fulfill({
      json: {
        source_from: '2026-11-01',
        source_through: '2026-11-22',
        published_at: '2026-11-23T03:10:00+09:00',
        data_version: 'a'.repeat(64),
        clean_count: 0,
        overdue: false,
      },
    }),
  );
  await login(page);
  await page.getByTestId('load-onbid-analytics').click();
  await expect(page.getByText('모델별 검증 오차', { exact: true })).toBeVisible();
  await expect(page.getByText(/확인된 국산 승용차\s*0건/)).toBeVisible();
  await expect(page.getByText('240만원', { exact: true })).toBeVisible();
  await expect(page.getByText('130만원', { exact: true })).toBeVisible();
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expectNoHorizontalOverflow(page);
    expect(
      (await page.getByTestId('load-onbid-analytics').boundingBox())!.height,
    ).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole('button', { name: '뒤로', exact: true }).click();
  await page.getByRole('button', { name: '계정 및 설정', exact: true }).click();
  await page.getByRole('button', { name: '로컬 서버 로그아웃', exact: true }).click();
  await page.goto('/analysis');
  await expect(page.getByText('모델별 검증 오차', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('load-onbid-analytics')).toBeDisabled();
});

test('imported analytics distinguishes zero local calls from unknown upstream collection', async ({
  page,
}) => {
  await page.route('**/api/v1/analytics/latest', (route) =>
    route.fulfill({
      json: {
        ...analytics,
        source: {
          ...analytics.source,
          original_collection_calls: null,
          source_format: 'onbid-export-v1',
          complete_scope: 'local_import',
          upstream_collection_verified: false,
        },
      },
    }),
  );
  await login(page);
  await page.getByTestId('load-onbid-analytics').click();
  await expect(page.getByText('모델별 검증 오차', { exact: true })).toBeVisible();
  await expect(
    page.getByText('이번 실행 API 호출 0회 · 원수집 API 호출 미확인', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('최초 API 수집 내역은 검증하지 않았어요', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('후보 평가 · 서비스 모델 자동 교체 없음', { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('onbid-analytics')).toContainText(
    '현재 차량 분석에 적용된 모델의 성능과 다를 수 있어요.',
  );
});

test('auction analysis preserves won units and explicitly avoids paid LLM calls', async ({
  page,
}) => {
  await page.route('**/api/v1/valuation/simulations', async (route) => {
    const input = route.request().postDataJSON();
    expect(input.use_llm).toBe(false);
    expect(input.monthly_upkeep_krw).toBe(150000);
    await route.fulfill({ json: auction });
  });
  await login(page);
  await page.getByRole('button', { name: '공매 차량 분석 열기', exact: true }).click();
  await page.getByRole('textbox', { name: '공매 분석 차종', exact: true }).fill('쏘나타');
  await page.getByRole('textbox', { name: '공매 분석 연식', exact: true }).fill('2018');
  await page.getByRole('button', { name: '학습 모델로 비교', exact: true }).click();
  await expect(page.getByTestId('onbid-result')).toContainText('예상 공매 낙찰가 800만원');
  await expect(page.getByTestId('onbid-result')).toContainText('합성 테스트 근거');
  await page.setViewportSize({ width: 360, height: 1000 });
  await expectNoHorizontalOverflow(page);
});

test('unconfigured model offers a local holding comparison using only previously entered values', async ({
  page,
}) => {
  await login(page);
  await page.getByRole('button', { name: '공매 차량 분석 열기', exact: true }).click();
  await page.getByLabel('공매 분석 차종', { exact: true }).fill('쏘나타');
  await page.getByLabel('공매 분석 연식', { exact: true }).fill('2018');
  await page.getByLabel('공매 분석 월 주행거리 (km)', { exact: true }).fill('700');
  const calls: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/v1\/(?:valuation|assistant)\//.test(request.url())) calls.push(request.url());
  });
  const response = page.waitForResponse((response) =>
    response.url().endsWith('/api/v1/valuation/simulations'),
  );
  await page.getByRole('button', { name: '학습 모델로 비교', exact: true }).click();
  const unavailable = await response;
  expect(unavailable.status()).toBe(503);
  expect((await unavailable.json()).error.code).toBe('model_unavailable');
  expect(unavailable.request().postDataJSON().use_llm).toBe(false);
  await expect(page.getByText('분석을 완료하지 못했어요', { exact: true })).toBeVisible();
  await expect(page.getByTestId('onbid-result')).toHaveCount(0);
  await expect(page.getByTestId('manual-holding-result')).toHaveCount(0);
  await page.getByRole('button', { name: '직접 입력한 유지비 비교', exact: true }).click();
  await expect(page.getByLabel('직접 입력 월 예상 주행거리 (km)', { exact: true })).toHaveValue(
    '700',
  );
  const upkeep = page.getByLabel('직접 입력 월 유지비 (만원)', { exact: true });
  await expect(upkeep).toHaveValue('');
  await upkeep.fill('14');
  await page.getByRole('button', { name: '보유 기간별 유지비 계산', exact: true }).click();
  await expect(page.getByTestId('manual-holding-result')).toContainText('누적 유지비 1,680,000원');
  await expect(page.getByTestId('onbid-result')).toHaveCount(0);
  expect(calls).toHaveLength(1);
});

test('a paid-only quota preserves price and shows template evidence', async ({ page }) => {
  const requests: boolean[] = [];
  await page.route('**/api/v1/valuation/simulations', async (route) => {
    const paid = route.request().postDataJSON().use_llm;
    requests.push(paid);
    if (paid) {
      await route.fulfill({
        status: 429,
        json: { error: { code: 'rate_limited', scope: 'paid_api', message: '유료 호출 한도' } },
      });
    } else {
      await route.fulfill({ json: auction });
    }
  });
  await login(page);
  await page.getByRole('button', { name: '공매 차량 분석 열기', exact: true }).click();
  await page.getByRole('textbox', { name: '공매 분석 차종', exact: true }).fill('쏘나타');
  await page.getByRole('textbox', { name: '공매 분석 연식', exact: true }).fill('2018');
  await page.getByRole('button', { name: 'GPT 근거 설명과 함께 비교', exact: true }).click();
  const result = page.getByTestId('onbid-result');
  await expect(result).toContainText('예상 공매 낙찰가 800만원');
  await expect(result).toContainText('GPT 설명을 사용할 수 없어 서버의 기본 근거를 표시해요.');
  expect(requests).toEqual([true, false]);
});

test('holding conditions use won and show a conditional horizon, then clear on input change', async ({
  page,
}) => {
  await page.route('**/api/v1/valuation/simulations', async (route) => {
    const input = route.request().postDataJSON();
    expect(input.holding_criteria).toEqual({
      minimum_hold_months: 6,
      target_sale_krw: 7_000_000,
      holding_budget_krw: 2_000_000,
    });
    expect(input.months).toEqual([0, 6, 12, 24]);
    const scenarios = input.months.map((months: number) => {
      if (months >= 12)
        return {
          months,
          status: 'deferred',
          age_years: 8 + months / 12,
          odometer_km: 48000 + 1000 * months,
          defer_reasons: ['outside_same_model_range:odometer_km'],
          holding: { status: 'deferred', minimum_hold_met: true },
        };
      return {
        ...auction.evidence.scenarios[0],
        months,
        age_years: 8 + months / 12,
        odometer_km: 48000 + 1000 * months,
        prediction_krw: months ? 7500000 : 8000000,
        assumed_upkeep_krw: months * 150000,
        depreciation_krw: months ? 500000 : 0,
        assumed_combined_cost_krw: months ? 1400000 : 0,
        holding: {
          status: months ? 'conditional' : 'unmet',
          minimum_hold_met: months >= 6,
          target_sale_met: true,
          holding_budget_met: true,
          low_price_conditions_met: false,
        },
      };
    });
    await route.fulfill({
      json: {
        ...auction,
        evidence: {
          ...auction.evidence,
          data_as_of: '2026-10-31',
          analysis_date: '2026-11-29',
          model_version: 'synthetic-browser',
          scenarios,
          holding_comparison: {
            criteria: input.holding_criteria,
            preference: 'longest_eligible_requested_horizon',
            status: 'conditional',
            months: 6,
          },
        },
      },
    });
  });
  await login(page);
  await page.getByRole('button', { name: '공매 차량 분석 열기', exact: true }).click();
  await page.getByLabel('공매 분석 차종', { exact: true }).fill('쏘나타');
  await page.getByLabel('공매 분석 연식', { exact: true }).fill('2018');
  await page.getByLabel('최소 보유기간 (개월, 선택)', { exact: true }).fill('6');
  await page.getByLabel('목표 매도가 (만원, 선택)', { exact: true }).fill('700');
  await page.getByLabel('누적 비용 한도 (만원, 선택)', { exact: true }).fill('200');
  await page.getByRole('button', { name: '24개월 비교 추가', exact: true }).click();
  await page.getByRole('button', { name: '학습 모델로 비교', exact: true }).click();
  const result = page.getByTestId('onbid-result');
  await expect(result).toContainText('가장 늦은 비교 시점은 6개월');
  await expect(result).toContainText('추가 보유 부담 1,400,000원');
  await expect(result).toContainText('같은 차종에서 관측한 주행거리 범위');
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoHorizontalOverflow(page);
  }
  await page.getByLabel('공매 분석 월 유지비 (만원)', { exact: true }).fill('25');
  await expect(result).toHaveCount(0);
});

test('malformed analytics never becomes a success dashboard', async ({ page }) => {
  await page.route('**/api/v1/analytics/latest', (route) =>
    route.fulfill({ json: { ...analytics, quality: { ...analytics.quality, clean_rows: 9999 } } }),
  );
  await login(page);
  await page.getByTestId('load-onbid-analytics').click();
  await expect(
    page.getByText('완료된 분석 결과의 형식을 확인할 수 없어요.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('모델별 검증 오차', { exact: true })).toHaveCount(0);
});

test('document excerpts distinguish plans from verified implementation without exposing source paths', async ({
  page,
}) => {
  await page.route('**/api/v1/knowledge/query', async (route) => {
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    expect(route.request().postDataJSON().use_llm).toBe(false);
    await route.fulfill({
      json: {
        ok: true,
        api_version: 'document-rag-v1',
        result: {
          question: 'PoC 계획과 현재 구현은 어떤 부분이 다른가요?',
          status: 'retrieval_only',
          answer_mode: 'verified_excerpts',
          sources: [
            {
              source_id: 'plan-1',
              document_title: '합성 계획서',
              source_uri: '/private/not-public.docx',
              location: '설계 방향 · 문단 3',
              status: 'plan',
              quote: '차량 상태 정보를 추가할 계획이다.',
              parent_text: '합성 원문',
            },
            {
              source_id: 'code-1',
              document_title: '합성 현재 구현',
              source_uri: '/private/internal-code',
              location: '전처리 · 함수 설명',
              status: 'code_verified',
              quote: '미확정 값은 누락 상태로 보존한다.',
              parent_text: '합성 원문',
            },
          ],
          answer_source_ids: ['plan-1', 'code-1'],
          limitations: ['계획을 구현 완료로 해석하지 마세요.'],
          retrieval: {
            method: 'bm25+pgvector-cosine-rrf',
            collection_id: 'synthetic-only',
            candidate_count: 2,
          },
        },
      },
    });
  });
  await login(page, 'documents');
  await page
    .getByRole('button', { name: 'PoC 계획과 현재 구현은 어떤 부분이 다른가요?', exact: true })
    .click();
  await page.getByTestId('search-document-knowledge').click();
  const result = page.getByTestId('document-knowledge-result');
  await expect(result).toContainText('검색된 문서 원문');
  await expect(result).toContainText('계획 문서 · 구현 확인 전');
  await expect(result).toContainText('현재 코드에서 확인');
  await expect(result).not.toContainText('/private/');
  await page.setViewportSize({ width: 360, height: 1000 });
  await expectNoHorizontalOverflow(page);
});

test('restricted document access explains the required account without displaying excerpts', async ({
  page,
}) => {
  await page.route('**/api/v1/knowledge/query', (route) =>
    route.fulfill({
      status: 403,
      json: {
        error: { code: 'knowledge_forbidden', message: 'restricted' },
      },
    }),
  );
  await login(page, 'documents');
  await page
    .getByRole('textbox', { name: '프로젝트 문서 질문', exact: true })
    .fill('현재 데이터 수집 과정은?');
  await page.getByTestId('search-document-knowledge').click();
  await expect(
    page.getByText('문서 검색 권한이 있는 계정으로 로그인해 주세요.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('document-knowledge-result')).toHaveCount(0);
});
