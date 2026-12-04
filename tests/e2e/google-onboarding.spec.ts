import { localBrowserNetworkOnly } from './localNetworkOnly';
import { expect, test, type Page, type Route } from '@playwright/test';
import paths from '../fixtures/navigation-seoul.json';
import { haversineMeters } from '../../src/domain/gps';
import catalog from '../../assets/vehicles/catalog.json';
import { readLocalSnapshot } from '../../src/services/deviceGarage';

test.beforeEach(async ({ context }) => {
  await localBrowserNetworkOnly(context);
});

// Every Google, Calendar, Hyundai, auction and GPT boundary below is a synthetic fixture.
// Kakao place/route responses also use synthetic values; source labels exercise the production response contract.
// These tests exercise the app's UI/state flow, not a real OAuth consent or inference call.
test.use({ timezoneId: 'Asia/Seoul' });
const api = 'https://google-onboarding-fixture.example.test';
const deadline = Date.now() + 30 * 86400000;
const token = 'synthetic_google_session_'.padEnd(43, 'a') + '_' + deadline;
const ticket = 'synthetic_google_ticket_'.padEnd(43, 'b');
const vehicle = {
  id: 'synthetic-avante-ad',
  name: '직접 정한 아반떼',
  model: '현대 아반떼 · 2016',
  powertrain: 'ICE',
  odometerKm: 100000,
  createdAt: '2026-12-02T00:00:00Z',
  catalogId: 'avante-ad-2016',
  manufacturer: '현대',
  modelName: '아반떼',
  modelYear: 2016,
  fuel: '휘발유',
};
const profile = {
  id: 'synthetic-google-account',
  email: 'google-onboarding@example.test',
  auth_provider: 'google',
  google_sub: 'synthetic-verified-google-subject',
  name: '김 테스트',
  given_name: '테스트',
  family_name: '김',
  picture: null,
};

const auction = {
  schema_version: 'auction-evidence-v1',
  status: 'no_match',
  method: 'structured-filter-retrieval',
  price_kind: 'auction_award',
  data_version: 'a'.repeat(64),
  data_as_of: '2026-12-02',
  source_from: '2010-01-04',
  total_records: 100,
  source_url: 'https://www.data.go.kr/data/15157252/openapi.do',
  filters: {
    make: '현대',
    model: '아반떼',
    model_year: 2016,
    fuel: '휘발유',
    year_min: 2014,
    year_max: 2018,
    mileage_min: 60000,
    mileage_max: 140000,
    from_date: '2023-12-04',
    through_date: '2026-12-02',
  },
  same_model_archive_count: 10,
  matched_count: 0,
  displayed_count: 0,
  cases: [],
  summary: null,
  monthly: [],
  costs: [{ months: 6, assumed_upkeep_krw: 900000, odometer_km: 106000 }],
  warnings: ['합성 UI 검증 자료이며 실제 낙찰 내역이 아닙니다.'],
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  page: Page,
  options: {
    delayedCompletion?: boolean;
    delayedCalendar?: boolean;
    owner?: boolean;
    persistentSession?: boolean;
    road?: keyof typeof paths;
    eventAt?: Date;
  } = {},
) {
  const completeGate = deferred();
  const calendarGate = deferred();
  const calls = {
    start: 0,
    complete: 0,
    mockImport: 0,
    resumed: 0,
    resumeOffline: false,
    sessionRevoked: false,
    samplePreview: 0,
    sampleSave: 0,
    hyundaiRequests: [] as string[],
    calendar: 0,
    calendarWeeks: 0,
    logout: 0,
    googlePopup: 0,
    browserWarnings: [] as string[],
    places: [] as string[],
    routes: [] as Record<string, unknown>[],
    valuation: [] as Record<string, unknown>[],
    auction: [] as Record<string, unknown>[],
    assistant: [] as Record<string, unknown>[],
  };
  page.on('console', (message) => {
    if (/Unsafe attempt to initiate navigation|Unexpected text node/.test(message.text()))
      calls.browserWarnings.push(message.text());
  });
  const arrival = new Date(Date.now() + 2 * 86400000);
  arrival.setUTCHours(1, 30, 0, 0);
  const event = {
    id: 'synthetic-calendar-event',
    title: '[합성 검증] 시청 미팅',
    start_at: (options.eventAt ?? arrival).toISOString(),
    end_at: new Date((options.eventAt ?? arrival).getTime() + 3600000).toISOString(),
    start_date: null,
    end_date: null,
    all_day: false,
    location: '서울시청',
  };
  let cancelledCompletionReleased = false;
  await page.route(`${api}/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await page.request.get(
      new URL(url.pathname + url.search, test.info().project.use.baseURL).href,
    );
    await route.fulfill({ response });
  });
  await page.context().route('https://accounts.google.com/**', async (route) => {
    calls.googlePopup++;
    await route.fulfill({
      contentType: 'text/html',
      body: '<h1>Synthetic Google consent fixture</h1><p>No real account request is made.</p>',
    });
  });
  async function fulfill(route: Route, json: unknown, status = 200) {
    const origin = route.request().headers().origin || new URL(page.url()).origin;
    try {
      await route.fulfill({
        status,
        json,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        },
      });
    } catch {
      /* Cancelling the app's fetch may dispose its intercepted request. */
    }
  }
  await page.route('**/api/v1/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return fulfill(route, {});
    const path = new URL(route.request().url()).pathname;
    if (options.persistentSession && path.endsWith('/auth/session/bind')) {
      expect(route.request().headers().authorization).toBe('Bearer ' + token);
      return fulfill(route, { proof: token.slice(22) });
    }
    if (options.persistentSession && path.endsWith('/auth/session/resume')) {
      calls.resumed++;
      if (calls.resumeOffline) return route.abort();
      if (calls.sessionRevoked) return fulfill(route, { error: { code: 'unauthorized' } }, 401);
      expect(route.request().postDataJSON()).toEqual({ proof: token.slice(22) });
      return fulfill(route, {
        access_token: token,
        token_type: 'bearer',
        user: profile,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        absolute_expires_at: new Date(deadline).toISOString(),
      });
    }
    if (path.endsWith('/web-push/resume')) {
      expect(route.request().postDataJSON()).toEqual({
        token: 'synthetic-drive-click',
        account: profile.id,
      });
      return fulfill(route, {
        access_token: token,
        token_type: 'bearer',
        user: profile,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        absolute_expires_at: new Date(deadline).toISOString(),
      });
    }
    if (path.includes('/hyundai')) calls.hyundaiRequests.push(path);
    if (path.endsWith('/vehicle-catalog'))
      return fulfill(route, {
        vehicles: catalog.map((entry) => ({
          ...entry,
          imageUrl: `/api/v1/vehicle-catalog/${entry.id}/image`,
        })),
        total: catalog.length,
      });
    if (path.endsWith('/auth/google/status')) return fulfill(route, { configured: true });
    if (path.endsWith('/auth/google/start')) {
      calls.start++;
      expect(route.request().postDataJSON()).toEqual({ platform: 'web' });
      const parameters = new URLSearchParams({
        response_type: 'code',
        code_challenge_method: 'S256',
        state: 's'.repeat(43),
        nonce: 'n'.repeat(43),
      });
      return fulfill(route, {
        authorization_url: `https://accounts.google.com/o/oauth2/v2/auth?${parameters}`,
        login_ticket: ticket,
        expires_in: 300,
      });
    }
    if (path.endsWith('/auth/google/complete')) {
      calls.complete++;
      expect(route.request().postDataJSON()).toEqual({ login_ticket: ticket });
      if (options.delayedCompletion) {
        await completeGate.promise;
        cancelledCompletionReleased = true;
      } else if (calls.complete === 1) return fulfill(route, { status: 'pending' });
      return fulfill(route, {
        status: 'complete',
        session: {
          access_token: token,
          token_type: 'bearer',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          absolute_expires_at: new Date(deadline).toISOString(),
          user: profile,
        },
        google_calendar: { connected: true },
      });
    }
    if (path.endsWith('/auth/logout')) {
      calls.logout++;
      return fulfill(route, { ok: true });
    }
    if (path.endsWith('/vehicles/hyundai-mock') || path.endsWith('/vehicles/hyundai-mock/status')) {
      calls.mockImport++;
      return fulfill(
        route,
        {
          error: { code: 'unexpected_synthetic_mock', message: 'Legacy Mock must not be called.' },
        },
        403,
      );
    }
    if (
      path.endsWith('/vehicles/hyundai-sample/preview') ||
      path.endsWith('/vehicles/hyundai-sample')
    ) {
      expect(route.request().headers().authorization).toBe(`Bearer ${token}`);
      expect(route.request().method()).toBe('POST');
      expect(new URL(route.request().url()).searchParams.get('powertrain')).toBe('ICE');
      const status = {
        source: 'hyundai_sample',
        is_mock: true,
        is_sample: true,
        transport_verified: true,
        odometer_km: 100000,
        received_at: vehicle.createdAt,
        observed_at: null,
        powertrain: 'ICE',
        model: '현대 샘플 차량 · 차종 미확인',
        vehicle_profile_source: 'user_selected_app_category',
      };
      if (path.endsWith('/preview')) {
        calls.samplePreview++;
        expect(route.request().postData()).toBeNull();
        return fulfill(route, { status });
      }
      calls.sampleSave++;
      expect(route.request().postDataJSON()).toEqual({
        name: vehicle.name,
        model: vehicle.model,
        catalogId: vehicle.catalogId,
        manufacturer: vehicle.manufacturer,
        modelName: vehicle.modelName,
        modelYear: vehicle.modelYear,
        fuel: vehicle.fuel,
      });
      return fulfill(route, { vehicle, status });
    }
    if (path.endsWith('/integrations'))
      return fulfill(route, {
        provider_mode: 'live',
        providers: {
          google_calendar: {
            mode: 'live',
            configured: true,
            connected: true,
            live_verified: false,
          },
          kakao: { mode: 'live', configured: true, connected: false, live_verified: false },
          hyundai: {
            mode: 'sample',
            configured: true,
            connected: calls.sampleSave > 0,
            live_verified: false,
          },
        },
      });
    if (path.endsWith('/calendar/events')) {
      const week = new URL(route.request().url()).searchParams.get('time_min');
      if (week) calls.calendarWeeks++;
      else calls.calendar++;
      expect(route.request().headers().authorization).toBe(`Bearer ${token}`);
      if (options.delayedCalendar) await calendarGate.promise;
      return fulfill(route, {
        source: 'live',
        events:
          week && !options.eventAt
            ? [
                {
                  ...event,
                  title: '주간 일정 검증',
                  start_at: new Date(Date.parse(week) + 12 * 3600000).toISOString(),
                  end_at: new Date(Date.parse(week) + 13 * 3600000).toISOString(),
                },
              ]
            : [event],
      });
    }
    if (path.endsWith('/vehicles/hyundai-registration'))
      return fulfill(route, { mode: options.owner ? 'owner' : 'sample' });
    if (path.endsWith('/integrations/hyundai/vehicles') && options.owner)
      return fulfill(
        route,
        { error: { code: 'hyundai_consent_required', message: '동의가 필요해요.' } },
        403,
      );
    if (path.endsWith('/places')) {
      const query = new URL(route.request().url()).searchParams.get('q')!;
      calls.places.push(query);
      const station = query === '서울역';
      return fulfill(route, {
        source: 'live',
        places: [
          {
            id: station ? 'synthetic-seoul-station' : 'synthetic-city-hall',
            name: query,
            address: station ? '합성 주소: 서울역' : '합성 주소: 서울시청',
            longitude: options.road
              ? paths[options.road].coordinates.at(-1)![0]
              : station
                ? 126.9706
                : 126.978,
            latitude: options.road
              ? paths[options.road].coordinates.at(-1)![1]
              : station
                ? 37.5547
                : 37.5665,
          },
        ],
      });
    }
    if (path.endsWith('/routes')) {
      const body = route.request().postDataJSON();
      calls.routes.push(body);
      const road = options.road
        ? paths[options.road].coordinates.map(([longitude, latitude]) => ({ longitude, latitude }))
        : null;
      const distance = road?.reduce(
        (total, point, i) => total + (i ? haversineMeters(point, road[i - 1]) : 0),
        0,
      );
      return fulfill(route, {
        source: 'live',
        distance_m: distance ? Math.round(distance) : 2200,
        geometry: road ?? [body.origin, body.destination],
        duration_s: 1620,
        arrival_at: body.arrival_at,
        departure_at: new Date(
          Date.parse(body.arrival_at) - (27 + body.walk_minutes + body.buffer_minutes) * 60000,
        ).toISOString(),
        computed_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 600000).toISOString(),
      });
    }
    if (path.endsWith('/auction/evidence')) {
      calls.auction.push(route.request().postDataJSON());
      return fulfill(route, { ok: true, evidence: auction });
    }
    if (path.endsWith('/assistant/query')) {
      calls.assistant.push(route.request().postDataJSON());
      return fulfill(route, {
        ok: true,
        api_version: 'assistant-v1',
        status: 'answered',
        answer: '합성 검증: 입력한 차량 조건으로 실제 낙찰 근거를 설명해요.',
        facts: [],
        valuation: null,
        provider: { status: 'completed', returned_model: 'synthetic-provider' },
        price_generation_by_llm: false,
        auction_evidence: auction,
      });
    }
    if (path.endsWith('/valuation/simulations')) {
      calls.valuation.push(route.request().postDataJSON());
      return fulfill(
        route,
        {
          error: {
            code: 'synthetic_price_boundary',
            message: '합성 검증: 실제 가격 모델은 호출하지 않았어요.',
          },
        },
        503,
      );
    }
    if (path.endsWith('/vehicles'))
      return fulfill(route, { vehicles: calls.sampleSave ? [vehicle] : [] });
    return fulfill(
      route,
      {
        error: {
          code: 'synthetic_unavailable',
          message: '합성 검증에서 제공하지 않는 경로입니다.',
        },
      },
      404,
    );
  });
  await page.goto(api);
  await expect(page.getByTestId('google-sign-in')).toBeEnabled();
  return {
    calls,
    event,
    completeGate,
    calendarGate,
    completionReleased: () => cancelledCompletionReleased,
  };
}

async function signIn(page: Page) {
  await page.getByTestId('google-sign-in').click();
  await expect(page).toHaveURL(/\/vehicle\?onboarding=1$/);
  await expect(page.getByRole('button', { name: '현대 계정 연동', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '수기로 작성', exact: true })).toBeVisible();
}

test('restoring a Google login keeps the sample preview available without importing a car', async ({
  page,
}) => {
  const { calls } = await fixture(page, { persistentSession: true });
  await signIn(page);
  await page.reload();
  await page.getByRole('button', { name: '현대 계정 연동', exact: true }).click();
  await expect(
    page.getByRole('button', { name: '현대 API로 차량 정보 불러오기', exact: true }),
  ).toBeVisible();
  expect([calls.start, calls.resumed, calls.samplePreview, calls.sampleSave]).toEqual([1, 1, 0, 0]);
});

test('Google login survives reload without notification permission and logout stays signed out', async ({
  page,
}) => {
  const setup = await fixture(page, { persistentSession: true });
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  await page.reload();
  await expect(page.getByRole('button', { name: '주행 시작', exact: true })).toBeVisible();
  expect(setup.calls.start).toBe(1);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(token);
  await account(page);
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByTestId('google-sign-in')).toBeVisible();
  const resumes = setup.calls.resumed;
  await page.reload();
  await expect(page.getByTestId('google-sign-in')).toBeVisible();
  expect(setup.calls.resumed).toBe(resumes);
});

test('offline cold restore retains login for retry without another Google consent', async ({
  page,
}) => {
  const setup = await fixture(page, { persistentSession: true });
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  setup.calls.resumeOffline = true;
  await page.reload();
  await expect(
    page.getByRole('button', { name: '저장된 로그인 다시 확인', exact: true }),
  ).toBeVisible();
  setup.calls.resumeOffline = false;
  await page.getByRole('button', { name: '저장된 로그인 다시 확인', exact: true }).click();
  await expect(page.getByRole('button', { name: '주행 시작', exact: true })).toBeVisible();
  expect(setup.calls.start).toBe(1);
});

test('revoked remembered Google login is rejected after reload', async ({ page }) => {
  const setup = await fixture(page, { persistentSession: true });
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  setup.calls.sessionRevoked = true;
  await page.reload();
  await expect(page.getByTestId('google-sign-in')).toBeVisible();
  await expect(page.getByRole('button', { name: '주행 시작', exact: true })).toHaveCount(0);
});

test('ordinary Google accounts reach Hyundai owner consent with an empty garage', async ({
  page,
}) => {
  const { calls } = await fixture(page, { owner: true });
  await signIn(page);
  await page.getByRole('button', { name: '현대 계정 연동', exact: true }).click();
  await expect(
    page.getByRole('button', { name: '현대 계정 연결 시작', exact: true }),
  ).toBeVisible();
  expect([calls.samplePreview, calls.sampleSave, calls.mockImport]).toEqual([0, 0, 0]);
});

async function registerOfficialSample(
  page: Page,
  calls: { samplePreview: number; sampleSave: number; mockImport: number },
  evidencePath?: string,
) {
  await page.getByRole('button', { name: '현대 계정 연동', exact: true }).click();
  await page.getByRole('button', { name: '현대 API로 차량 정보 불러오기', exact: true }).click();
  await expect(page.getByText('현대 개발자 API 샘플', { exact: true })).toBeVisible();
  const mileage = page.getByRole('textbox', { name: '현재 누적 주행거리 (km)', exact: true });
  await expect(mileage).toHaveValue('100000');
  await expect(mileage).not.toBeEditable();
  expect(calls.samplePreview).toBe(1);
  expect(calls.sampleSave).toBe(0);
  if (evidencePath) await page.screenshot({ path: evidencePath });
  expect(
    JSON.parse((await page.evaluate(() => localStorage.getItem('@drivemate/state:v1')))!).vehicles,
  ).toEqual([]);
  await expect(page.getByRole('textbox', { name: '차량 연식 (년)', exact: true })).toHaveValue(
    '2016',
  );
  await expect(page.getByRole('textbox', { name: '차량 이름', exact: true })).toHaveValue(
    '나의 아반떼',
  );
  await page.getByRole('textbox', { name: '차량 이름', exact: true }).fill(vehicle.name);
  await page.getByRole('button', { name: /^분석에 사용할 차량 세부 정보/ }).click();
  await expect(page.getByRole('textbox', { name: '등록 연료 (선택)', exact: true })).toHaveValue(
    '휘발유',
  );
  await page.getByRole('button', { name: '등록하고 시작하기', exact: true }).click();
  await expect(page.getByRole('tab', { name: '내 차', exact: true })).toBeVisible();
  expect(calls.sampleSave).toBe(1);
  expect(calls.mockImport).toBe(0);
}

async function account(page: Page) {
  await page.getByRole('button', { name: /^(계정 및 설정|로그인 및 설정|설정)$/ }).click();
  await expect(page.getByText(profile.email, { exact: true })).toBeVisible();
}

test('Google login imports no Hyundai data until explicit official SAMPLE preview and save; profile, selected photo, auction analysis and Calendar remain coherent', async ({
  page,
}, testInfo) => {
  test.setTimeout(90000);
  const setup = await fixture(page);
  await signIn(page);
  expect(setup.calls.hyundaiRequests).toEqual([]);
  expect(setup.calls.mockImport).toBe(0);
  expect(
    JSON.parse((await page.evaluate(() => localStorage.getItem('@drivemate/state:v1')))!).vehicles,
  ).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('google-vehicle-options.png') });
  await registerOfficialSample(
    page,
    setup.calls,
    testInfo.outputPath('google-official-sample-preview.png'),
  );
  expect(setup.calls.calendar).toBe(0);
  await expect.poll(() => setup.calls.googlePopup).toBe(1);
  await account(page);
  await expect(page.getByRole('button', { name: '일정 불러오기', exact: true })).toBeVisible();
  const profileCard = page.getByText(profile.email, { exact: true }).locator('..');
  await expect(profileCard.getByText(profile.name, { exact: true })).toBeVisible();
  await expect(page.getByText('Google 계정으로 로그인됨', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('google-profile.png') });
  await page.getByRole('tab', { name: '내 차', exact: true }).click();
  await expect(page.getByRole('button', { name: / · 차량 선택$/ })).toContainText(vehicle.name);
  const selectedCar = page.getByRole('button', { name: / · 차량 선택$/ });
  await expect(selectedCar.locator('..').getByTestId('vehicle-odometer')).toHaveText('100,000');
  const photo = selectedCar.locator('xpath=ancestor::div[.//img][1]').locator('img');
  await expect(photo).toHaveCount(1);
  await expect(photo).toHaveAttribute('src', /avante-ad-2016/);
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(photo).not.toHaveAttribute('src', /cn7/);
  await page.screenshot({ path: testInfo.outputPath('google-manual-sample-avante-ad.png') });
  await page.getByRole('tab', { name: 'AI 상담', exact: true }).click();
  await page.getByRole('button', { name: '차량 조건·유지비 확인', exact: true }).click();
  for (const [label, value] of [
    ['제조사 (미상이면 비움)', '현대'],
    ['실제 모델명', '아반떼'],
    ['연식', '2016'],
    ['누적 주행거리 (km)', '100000'],
    ['연료 (미상이면 비움)', '휘발유'],
  ]) {
    await expect(page.getByRole('textbox', { name: label, exact: true })).toHaveValue(value);
  }
  await page.getByRole('textbox', { name: '월 유지비 (만원)', exact: true }).fill('15');
  await page.getByRole('button', { name: '차량 분석 시작', exact: true }).click();
  await expect.poll(() => setup.calls.auction.length).toBe(1);
  await expect.poll(() => setup.calls.assistant.length).toBe(1);
  expect(setup.calls.valuation).toEqual([]);
  expect(setup.calls.auction[0]).toMatchObject({
    vehicle: {
      make: '현대',
      model: '아반떼',
      model_year: 2016,
      fuel: '휘발유',
      odometer_km: 100000,
    },
  });
  expect(setup.calls.assistant[0]).toHaveProperty('auction_analysis', setup.calls.auction[0]);
  await expect(
    page.getByText('합성 검증: 입력한 차량 조건으로 실제 낙찰 근거를 설명해요.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
  await expect(page.getByRole('heading', { name: '주간 이동 계획표' })).toBeVisible();
  await expect(page.getByText(/· 주간 일정 검증/)).toBeVisible();
  await page.getByRole('button', { name: '일정으로 계획', exact: true }).click();
  await expect(
    page.getByRole('button', { name: `${setup.event.title} 일정 선택`, exact: true }),
  ).toBeVisible();
  expect(setup.calls.calendar).toBe(1); // Loaded on entry, without pressing refresh.
  await page.getByRole('button', { name: `${setup.event.title} 일정 선택`, exact: true }).click();
  await expect(page.getByRole('textbox', { name: '도착지', exact: true })).toHaveValue('서울시청');
  await expect(page.getByRole('textbox', { name: '도착 날짜', exact: true })).toHaveValue(
    setup.event.start_at.slice(0, 10),
  );
  await expect(page.getByRole('textbox', { name: '도착 시간 · 24시간', exact: true })).toHaveValue(
    '10:30',
  );
  const origin = page.getByRole('textbox', { name: '출발지', exact: true });
  await origin.fill('서');
  await origin.fill('서울역');
  await page.getByRole('button', { name: '출발지로 서울역 선택', exact: true }).click();
  await page.getByRole('textbox', { name: '도착지', exact: true }).focus();
  await page.getByRole('button', { name: '도착지로 서울시청 선택', exact: true }).click();
  expect(setup.calls.places).toEqual(['서울역', '서울시청']);
  await page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '예상 운전 시간 (분)', exact: true })).toHaveValue(
    '27',
  );
  expect(setup.calls.routes[0]).toEqual({
    planning: true,
    origin: { longitude: 126.9706, latitude: 37.5547 },
    destination: { longitude: 126.978, latitude: 37.5665 },
    arrival_at: setup.event.start_at,
    walk_minutes: 10,
    buffer_minutes: 10,
  });
  await page.getByRole('button', { name: '계획 저장하고 확인', exact: true }).click();
  await expect(page.getByRole('button', { name: '출발 알림 관리', exact: true })).toBeVisible();
  const saved = readLocalSnapshot(
    await page.evaluate(() => localStorage.getItem('@drivemate/state:v1')!),
  );
  expect(saved.parsed.ok).toBe(true);
  if (saved.parsed.ok) {
    expect(saved.parsed.state.plans[0]).toMatchObject({
      vehicleId: vehicle.id,
      eventTitle: setup.event.title,
      eventAt: setup.event.start_at,
      destination: '서울시청',
      origin: '서울역',
      driveMinutes: 27,
      distanceKm: 2.2,
      destinationPoint: { longitude: 126.978, latitude: 37.5665 },
    });
    expect(saved.parsed.state.vehicles).toHaveLength(1);
  }
  await page.screenshot({ path: testInfo.outputPath('google-calendar-kakao-plan.png') });
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  expect(storage).not.toContain(token);
  expect(storage).not.toContain(ticket);
  expect(setup.calls.browserWarnings).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
});

test('registered vehicle opens its own manual and sourced engine specification', async ({
  page,
}) => {
  const setup = await fixture(page);
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  await page.getByRole('tab', { name: '내 차', exact: true }).click();
  await page.getByRole('button', { name: '차량 문서', exact: true }).click();
  await expect(page.getByRole('link', { name: /취급설명서 PDF 열기/ })).toHaveAttribute(
    'href',
    'https://ownersmanual.hyundai.com/full_pdf/AD/2016/ko_KR',
  );
  await expect(page.getByRole('link', { name: /엔진 오일량 점검/ })).toHaveAttribute(
    'href',
    /AD\/2016\/ko_KR#page=924$/,
  );
  await expect(page.getByText(/쏘나타|아이오닉/)).toHaveCount(0);
  await page.getByRole('button', { name: '뒤로', exact: true }).first().click();
  await page.getByRole('tab', { name: 'AI 상담', exact: true }).click();
  await page.getByRole('textbox', { name: 'AI 상담 질문' }).fill('내 차 배기량과 최고출력은?');
  await page.getByRole('button', { name: 'AI에게 보내기' }).click();
  await expect(page.getByText('휘발유 · 배기량 1,591 cc · 최고출력 132 PS')).toBeVisible();
  await expect(page.getByRole('link', { name: /현대자동차 국내 제원 원문/ })).toHaveAttribute(
    'href',
    /2015-avante-ad$/,
  );
});

test('direct directions show emergency GPS and only save a drive after confirmation', async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  const setup = await fixture(page);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 37.5547, longitude: 126.9706, accuracy: 7 });
  // Chromium's emulated coordinate keeps the instant setGeolocation was called.
  // A new one-shot device reading has its own observation time, even at the same coordinates.
  await page.evaluate(() =>
    Object.defineProperty(navigator.geolocation, 'getCurrentPosition', {
      configurable: true,
      value: (accept: PositionCallback) =>
        accept({
          coords: { latitude: 37.5547, longitude: 126.9706, accuracy: 7 },
          timestamp: Date.now(),
        } as GeolocationPosition),
    }),
  );
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  const snapshot = async () => {
    const parsed = readLocalSnapshot(
      await page.evaluate(() => localStorage.getItem('@drivemate/state:v1')!),
    ).parsed;
    if (!parsed.ok) throw Error('Invalid test garage');
    return parsed.state;
  };
  const initial = await snapshot();
  for (const save of [false, true]) {
    await page.getByRole('tab', { name: '홈', exact: true }).click();
    await page.getByRole('button', { name: '길찾기', exact: true }).click();
    await expect(page.getByRole('heading', { name: '길찾기', exact: true })).toBeVisible();
    await expect(
      page.frameLocator('iframe[title="DriveMate 경로 지도"]').locator('#map'),
    ).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);
    await expect(page.getByRole('textbox', { name: '출발지', exact: true })).toHaveValue(
      '현재 위치',
    );
    await page.getByRole('textbox', { name: '도착지', exact: true }).fill('서울시청');
    await page.getByRole('button', { name: '도착지로 서울시청 선택', exact: true }).click();
    await page.getByRole('button', { name: '이 경로로 안내 시작', exact: true }).click();
    await expect(page.locator('iframe[title="DriveMate 경로 지도"]')).toBeVisible();
    await expect.poll(async () => (await snapshot()).activeTrip?.destination).toBe('서울시청');
    await page.getByRole('button', { name: '긴급 도움', exact: true }).click();
    await expect(page.getByText('위도 37.55470, 경도 126.97060', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: '2016 아반떼 사고 시 조치 · 6-26' }),
    ).toBeVisible();
    await page.getByRole('button', { name: '의도치 않은 가속', exact: true }).click();
    await expect(page.getByText(/브레이크 페달을 강하게 계속/)).toBeVisible();
    await page.getByRole('button', { name: '길안내로 돌아가기', exact: true }).click();
    await page.getByRole('button', { name: '안내 종료', exact: true }).click();
    expect((await snapshot()).trips).toEqual(initial.trips);
    await page
      .getByRole('button', {
        name: save ? '주행 종료 · 기록 저장' : '저장하지 않고 종료',
        exact: true,
      })
      .click();
    await expect.poll(async () => (await snapshot()).activeTrip).toBeNull();
    const after = await snapshot();
    expect(after.plans).toEqual(initial.plans);
    expect(after.trips).toHaveLength(initial.trips.length + Number(save));
    if (save) expect(after.trips.find((t) => t.destination === '서울시청')?.planId).toBeUndefined();
    await page.getByRole('button', { name: '뒤로', exact: true }).first().click();
  }
  expect(setup.calls.calendar).toBe(0);
  expect(setup.calls.calendarWeeks).toBe(0);
});

test('a cold web app restores the valid account and opens the clicked calendar destination', async ({
  page,
}) => {
  const setup = await fixture(page);
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, 'getCurrentPosition', {
      configurable: true,
      value: (cb: PositionCallback) =>
        cb({
          coords: { latitude: 37.5547, longitude: 126.9706, accuracy: 4 },
          timestamp: Date.now(),
        } as GeolocationPosition),
    });
  });
  // The service worker writes this receipt only from the notificationclick event.
  await page.evaluate(
    async ({ account, event }) => {
      const data = {
        token: 'synthetic-drive-click',
        kind: 'calendar',
        account,
        id: 'calendar/' + account + '/' + event.id,
        time: Date.now() + 600000,
        title: event.title,
        location: event.location,
        clickedAt: Date.now(),
      };
      await (
        await caches.open('drivemate-drive-reminders-v1')
      ).put('/__drive_push/action/' + account, new Response(JSON.stringify(data)));
    },
    { account: profile.id, event: setup.event },
  );
  await page.goto(api);
  await expect(page.getByRole('button', { name: '안내 종료', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByText(setup.event.title, { exact: true })).toBeVisible();
  expect(setup.calls.routes).toHaveLength(1);
  expect(setup.calls.start).toBe(1);
});

test('a named calendar alert opens in-app driving only when the user presses drive', async ({
  page,
}) => {
  test.setTimeout(90000);
  const setup = await fixture(page, { eventAt: new Date(Date.now() + 11 * 60000) });
  await page.clock.install();
  await page.evaluate(() => {
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: class {
        static permission = 'denied';
      },
    });
    Object.defineProperty(navigator.geolocation, 'getCurrentPosition', {
      configurable: true,
      value: (accept: PositionCallback) =>
        accept({
          coords: { latitude: 37.5547, longitude: 126.9706, accuracy: 4 },
          timestamp: Date.now(),
        } as GeolocationPosition),
    });
  });
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
  await page.getByRole('button', { name: '일정 시작 10분 전 알림', exact: true }).click();
  await expect(page.getByRole('button', { name: '일정 알림 해제', exact: true })).toBeVisible();
  await page.clock.fastForward(61000);
  await expect(
    page.getByText(setup.event.title + ' · 일정 시작 10분 전', { exact: true }),
  ).toBeVisible();
  expect(setup.calls.routes).toHaveLength(0);
  await page.getByRole('button', { name: '주행', exact: true }).click();
  await expect(page.locator('iframe[title="DriveMate 경로 지도"]')).toBeVisible();
  await expect(page.getByRole('button', { name: '안내 종료', exact: true })).toBeVisible();
  await expect(page.getByText(setup.event.title, { exact: true })).toBeVisible();
  expect(setup.calls.routes).toHaveLength(1);
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('@drivemate/state:v1')!).plans),
  ).toEqual([]);
  expect(page.context().pages()).toHaveLength(1);
});

test('home drive immediately opens the full-screen in-app navigator before asking for a destination', async ({
  page,
}) => {
  const setup = await fixture(page);
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  await page.getByRole('button', { name: '주행 시작', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'DriveMate 내비' })).toBeVisible();
  await expect(page.locator('iframe[title="DriveMate 경로 지도"]')).toBeVisible();
  expect(setup.calls.routes).toHaveLength(0);
  await page.getByRole('button', { name: '목적지 입력' }).click();
  await expect(page.getByRole('textbox', { name: '도착지', exact: true })).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
});

test('directions let the user browse a route with a manual origin when GPS is denied', async ({
  page,
}) => {
  const setup = await fixture(page);
  await signIn(page);
  await registerOfficialSample(page, setup.calls);
  await page.evaluate(() =>
    Object.defineProperty(navigator.geolocation, 'getCurrentPosition', {
      configurable: true,
      value: (_success: PositionCallback, error: PositionErrorCallback) =>
        error({ code: 1, message: 'denied' } as GeolocationPositionError),
    }),
  );
  await page.getByRole('button', { name: '길찾기', exact: true }).click();
  await expect(page.locator('iframe[title="DriveMate 경로 지도"]')).toBeVisible();
  await expect(page.getByText(/출발지를 직접 검색할 수도 있어요/)).toBeVisible();
  await page.getByRole('textbox', { name: '도착지', exact: true }).fill('서울시청');
  await page.getByRole('button', { name: '도착지로 서울시청 선택', exact: true }).click();
  await page.getByRole('textbox', { name: '출발지', exact: true }).fill('서울역');
  await page.getByRole('button', { name: '출발지로 서울역 선택', exact: true }).click();
  await expect(page.getByText(/^자동차 경로 ·/)).toBeVisible();
  expect(setup.calls.routes).toHaveLength(1);
  await page.getByRole('button', { name: '닫기', exact: true }).click();
  expect(setup.calls.calendarWeeks).toBe(0);
  expect(page.context().pages()).toHaveLength(1);
});

for (const road of ['seoulStationCityHall', 'gangnam'] as const) {
  test(`GPS stream follows the ${road} road and saves on confirmation`, async ({ page }) => {
    const calendar = road === 'seoulStationCityHall';
    const coordinates = paths[road].coordinates.map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }));
    const initial = coordinates[0];
    const setup = await fixture(page, { road });
    await signIn(page);
    await registerOfficialSample(page, setup.calls);
    await page.clock.install();
    await page.evaluate((origin) => {
      const listeners = new Map<number, PositionCallback>();
      const sample = (at: typeof origin) =>
        ({
          coords: {
            ...at,
            accuracy: 6,
            speed: null,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
          },
          timestamp: Date.now(),
        }) as GeolocationPosition;
      let sequence = 0;
      Object.defineProperties(navigator.geolocation, {
        getCurrentPosition: {
          configurable: true,
          value: (cb: PositionCallback) => cb(sample(origin)),
        },
        watchPosition: {
          configurable: true,
          value: (cb: PositionCallback) => {
            listeners.set(++sequence, cb);
            return sequence;
          },
        },
        clearWatch: { configurable: true, value: (id: number) => listeners.delete(id) },
      });
      window.addEventListener('drivemate-test-location', (e) => {
        for (const cb of listeners.values()) cb(sample((e as CustomEvent).detail));
      });
    }, initial);
    if (calendar) {
      await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
      await page.getByRole('button', { name: '일정 장소로 길안내', exact: true }).click();
      await expect(page.getByRole('textbox', { name: '도착지', exact: true })).toHaveValue(
        '서울시청',
      );
    } else {
      await page.getByRole('button', { name: '길찾기', exact: true }).click();
      await page.getByRole('textbox', { name: '도착지', exact: true }).fill('강남역 인근');
    }
    const destination = calendar ? '서울시청' : '강남역 인근';
    await page.getByRole('button', { name: `도착지로 ${destination} 선택`, exact: true }).click();
    await expect(page.getByText(/^자동차 경로 ·/)).toBeVisible();
    await expect.poll(() => setup.calls.routes.length).toBe(1);
    expect(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem('@drivemate/state:v1')!).activeTrip,
      ),
    ).toBeNull();
    await page.getByRole('button', { name: '이 경로로 안내 시작', exact: true }).click();
    await expect(page.locator('iframe[title="DriveMate 경로 지도"]')).toBeVisible();
    await expect.poll(() => setup.calls.routes.length).toBe(1);
    const frame = page.frameLocator('iframe[title="DriveMate 경로 지도"]');
    // Capture the messages actually delivered to the map, with the external SDK offline.
    await frame.locator('body').evaluate(() => {
      window.addEventListener('message', (e) => {
        if (e.data?.type === 'position' && e.data.data) {
          document.body.dataset.testPosition = JSON.stringify(e.data.data);
        }
      });
    });
    for (const point of coordinates) {
      await page.clock.fastForward(4500);
      await page.evaluate(
        (p) => window.dispatchEvent(new CustomEvent('drivemate-test-location', { detail: p })),
        point,
      );
      await expect
        .poll(async () => {
          const raw = await frame.locator('body').getAttribute('data-test-position');
          return raw ? haversineMeters(JSON.parse(raw), point) : Infinity;
        })
        .toBeLessThan(5);
    }
    await expect(page.getByRole('heading', { name: '목적지에 도착했어요' })).toBeVisible();
    expect(setup.calls.routes).toHaveLength(1);
    await page.getByRole('button', { name: '안내 종료', exact: true }).click();
    await page.getByRole('button', { name: '주행 종료 · 기록 저장', exact: true }).click();
    await expect
      .poll(async () => {
        const result = readLocalSnapshot(
          await page.evaluate(() => localStorage.getItem('@drivemate/state:v1')!),
        ).parsed;
        if (!result.ok) return false;
        const trip = result.state.trips.find((t) => t.destination === destination);
        return !!trip && trip.distanceKm > 0.1 && !trip.planId && !result.state.plans.length;
      })
      .toBe(true);
    expect(setup.calls.calendarWeeks > 0).toBe(calendar);
  });
}

test('cancelling synthetic Google completion cannot install a late session or import any Hyundai data', async ({
  page,
}) => {
  const setup = await fixture(page, { delayedCompletion: true });
  await page.getByTestId('google-sign-in').click();
  await expect.poll(() => setup.calls.complete).toBe(1);
  await page.getByRole('button', { name: 'Google 로그인 취소', exact: true }).click();
  await expect(page.getByTestId('google-sign-in')).toBeEnabled();
  await expect(page.getByText('Google 로그인을 취소했어요.', { exact: true })).toBeVisible();
  setup.completeGate.resolve();
  await expect.poll(setup.completionReleased).toBe(true);
  await expect(page.getByTestId('google-sign-in')).toBeVisible();
  expect(setup.calls.hyundaiRequests).toEqual([]);
  expect(setup.calls.mockImport).toBe(0);
  expect(setup.calls.calendar).toBe(0);
  expect(setup.calls.browserWarnings).toEqual([]);
  await expect(page.getByText(profile.email, { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(token);
});

test('a late synthetic Calendar response cannot reappear after the Google session is logged out', async ({
  page,
}) => {
  const setup = await fixture(page, { delayedCalendar: true });
  await signIn(page);
  expect(setup.calls.hyundaiRequests).toEqual([]);
  await registerOfficialSample(page, setup.calls);
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
  await page.getByRole('button', { name: '일정으로 계획', exact: true }).click();
  await expect.poll(() => setup.calls.calendar).toBe(1);
  await page.getByRole('button', { name: '뒤로', exact: true }).first().click();
  await account(page);
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByTestId('google-sign-in')).toBeVisible();
  setup.calendarGate.resolve();
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await page.goto(`${api}/trips`);
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '이동 계획', exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: `${setup.event.title} 일정 선택`, exact: true }),
  ).toHaveCount(0);
  expect(setup.calls.logout).toBe(1);
  expect(setup.calls.calendar).toBe(1);
  expect(setup.calls.browserWarnings).toEqual([]);
});
