import { localBrowserNetworkOnly } from './localNetworkOnly';
import { expect, test, type Page, type Route } from '@playwright/test';
import catalog from '../../assets/vehicles/catalog.json';
import { readLocalSnapshot } from '../../src/services/deviceGarage';

test.beforeEach(async ({ context }) => {
  await localBrowserNetworkOnly(context);
});

// Every Google, Calendar, Hyundai and ML boundary below is a synthetic fixture.
// Kakao place/route responses also use synthetic values; source labels exercise the production response contract.
// These tests exercise the app's UI/state flow, not a real OAuth consent or inference call.
test.use({ timezoneId: 'Asia/Seoul' });
const api = 'https://google-onboarding-fixture.example.test';
const token = 'synthetic_google_session_'.padEnd(43, 'a');
const ticket = 'synthetic_google_ticket_'.padEnd(43, 'b');
const vehicle = {
  id: 'synthetic-avante-ad',
  name: '아반떼 Mock',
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

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  page: Page,
  options: { delayedCompletion?: boolean; delayedCalendar?: boolean } = {},
) {
  const completeGate = deferred();
  const calendarGate = deferred();
  const calls = {
    start: 0,
    complete: 0,
    mockImport: 0,
    calendar: 0,
    logout: 0,
    googlePopup: 0,
    browserWarnings: [] as string[],
    places: [] as string[],
    routes: [] as Record<string, unknown>[],
    valuation: [] as Record<string, unknown>[],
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
    start_at: arrival.toISOString(),
    end_at: new Date(arrival.getTime() + 3600000).toISOString(),
    start_date: null,
    end_date: null,
    all_day: false,
    location: '서울시청',
  };
  let cancelledCompletionReleased = false;
  await page.addInitScript((server) => {
    localStorage.setItem('@drivemate/backend-url:v1', server);
  }, api);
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
          user: profile,
        },
        google_calendar: { connected: true },
      });
    }
    if (path.endsWith('/auth/logout')) {
      calls.logout++;
      return fulfill(route, { ok: true });
    }
    if (path.endsWith('/vehicles/hyundai-mock/status')) {
      expect(route.request().headers().authorization).toBe(`Bearer ${token}`);
      return fulfill(route, {
        eligible: true,
        connected: calls.mockImport > 0,
        source: 'hyundai_mock',
        is_mock: true,
        is_sample: false,
        live_supported: false,
        reason: 'synthetic_vehicle_available',
        notice: '합성 검증용 Mock 차량입니다.',
      });
    }
    if (path.endsWith('/vehicles/hyundai-mock')) {
      calls.mockImport++;
      expect(route.request().method()).toBe('POST');
      expect(route.request().postData()).toBeNull();
      return fulfill(route, {
        vehicle,
        status: {
          source: 'hyundai_mock',
          is_mock: true,
          is_sample: false,
          live_verified: false,
          vehicle_profile_source: 'synthetic_avante_ad_2016',
          initial_odometer_km: 100000,
          created_at: vehicle.createdAt,
          notice: '합성 검증용 Mock 차량입니다.',
        },
      });
    }
    if (path.endsWith('/calendar/events')) {
      calls.calendar++;
      expect(route.request().headers().authorization).toBe(`Bearer ${token}`);
      if (options.delayedCalendar) await calendarGate.promise;
      return fulfill(route, { source: 'live', events: [event] });
    }
    if (path.endsWith('/vehicles/hyundai-registration')) return fulfill(route, { mode: 'mock' });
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
            longitude: station ? 126.9706 : 126.978,
            latitude: station ? 37.5547 : 37.5665,
          },
        ],
      });
    }
    if (path.endsWith('/routes')) {
      const body = route.request().postDataJSON();
      calls.routes.push(body);
      return fulfill(route, {
        source: 'live',
        distance_m: 2200,
        duration_s: 1620,
        arrival_at: body.arrival_at,
        departure_at: new Date(
          Date.parse(body.arrival_at) - (27 + body.walk_minutes + body.buffer_minutes) * 60000,
        ).toISOString(),
        computed_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 600000).toISOString(),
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
      return fulfill(route, { vehicles: calls.mockImport ? [vehicle] : [] });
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
  await page.goto('/');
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
  await expect(page.getByRole('tab', { name: '내 차', exact: true })).toBeVisible();
}

async function account(page: Page) {
  await page.getByRole('button', { name: /^(계정 및 설정|로그인 및 설정)$/ }).click();
  await expect(page.getByText(profile.email, { exact: true })).toBeVisible();
}

test('synthetic Google onboarding shows profile and accurate AD mock, preserves ML inputs and imports Calendar time/place', async ({
  page,
}, testInfo) => {
  test.setTimeout(90000);
  const setup = await fixture(page);
  await signIn(page);
  expect(setup.calls.mockImport).toBe(1);
  expect(setup.calls.calendar).toBe(0);
  await expect.poll(() => setup.calls.googlePopup).toBe(1);
  await account(page);
  await expect(page.getByText(profile.name, { exact: true })).toBeVisible();
  await expect(page.getByText('성: 김 · 이름: 테스트', { exact: true })).toBeVisible();
  await expect(page.getByText('Google 계정으로 로그인됨', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('google-profile.png') });
  await page.getByRole('tab', { name: '내 차', exact: true }).click();
  await expect(page.getByRole('button', { name: / · 차량 선택$/ })).toContainText('아반떼 Mock');
  const selectedCar = page.getByRole('button', { name: / · 차량 선택$/ });
  await expect(selectedCar.locator('..').getByTestId('vehicle-odometer')).toHaveText('100,000');
  const photo = selectedCar.locator('xpath=ancestor::div[.//img][1]').locator('img');
  await expect(photo).toHaveCount(1);
  await expect(photo).toHaveAttribute('src', /avante-ad-2016/);
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(photo).not.toHaveAttribute('src', /cn7/);
  await page.screenshot({ path: testInfo.outputPath('google-mock-avante-ad.png') });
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
  await page.getByRole('button', { name: '입력 확인하고 공매 가격 분석', exact: true }).click();
  await expect.poll(() => setup.calls.valuation.length).toBe(1);
  expect(setup.calls.valuation[0]).toMatchObject({
    use_llm: false,
    vehicle: {
      make: '현대',
      model: '아반떼',
      model_year: 2016,
      fuel: '휘발유',
      odometer_km: 100000,
    },
  });
  await expect(
    page.getByText('합성 검증: 실제 가격 모델은 호출하지 않았어요.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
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
  await page.getByRole('textbox', { name: '출발지', exact: true }).fill('서울역');
  for (const [label, place] of [
    ['출발지', '서울역'],
    ['도착지', '서울시청'],
  ]) {
    await page.getByRole('button', { name: `${label} 검색`, exact: true }).click();
    await page.getByRole('button', { name: `${label}로 ${place} 선택`, exact: true }).click();
  }
  expect(setup.calls.places).toEqual(['서울역', '서울시청']);
  await page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '예상 운전 시간 (분)', exact: true })).toHaveValue(
    '27',
  );
  expect(setup.calls.routes[0]).toEqual({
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

test('cancelling synthetic Google completion cannot install a late session or mock vehicle', async ({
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
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
  await page.getByRole('button', { name: '일정으로 계획', exact: true }).click();
  await expect.poll(() => setup.calls.calendar).toBe(1);
  await page.getByRole('button', { name: '뒤로', exact: true }).first().click();
  await account(page);
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByTestId('google-sign-in')).toBeVisible();
  setup.calendarGate.resolve();
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
  await page.getByRole('button', { name: '일정으로 계획', exact: true }).click();
  await expect(
    page.getByRole('button', { name: '캘린더 일정 새로고침', exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole('button', { name: `${setup.event.title} 일정 선택`, exact: true }),
  ).toHaveCount(0);
  expect(setup.calls.logout).toBe(1);
  expect(setup.calls.calendar).toBe(1);
  expect(setup.calls.browserWarnings).toEqual([]);
});
