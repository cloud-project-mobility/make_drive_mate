import { localBrowserNetworkOnly } from './localNetworkOnly';
import { readLocalSnapshot } from '../../src/services/deviceGarage';
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await localBrowserNetworkOnly(context);
});

const backendUrl = process.env.DRIVEMATE_BACKEND_URL;
test.skip(
  !backendUrl,
  'Set DRIVEMATE_BACKEND_URL to a running mock-mode backend for real HTTP integration tests.',
);

async function register(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '예시 차량으로 둘러보기', exact: true }).click();
  await page.getByRole('button', { name: '로그인 및 설정', exact: true }).click();
  await page.getByRole('button', { name: '서버 설정 펼치기', exact: true }).click();
  await page.getByRole('textbox', { name: '백엔드 서버 주소', exact: true }).fill(backendUrl!);
  await page.getByRole('button', { name: '서버 연결 확인', exact: true }).click();
  await expect(page.getByText('서버 연결됨 · 외부 데이터는 예시', { exact: true })).toBeVisible();
  const email = `browser-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
  const password = 'local-demo-only-2026';
  await page.getByRole('textbox', { name: '테스트 계정 이메일', exact: true }).fill(email);
  await page.getByLabel('테스트 계정 비밀번호', { exact: true }).fill(password);
  await page.getByRole('button', { name: '회원가입으로 전환', exact: true }).click();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/auth/register') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '로컬 테스트 계정 만들기', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await expect(page.getByText(email, { exact: true })).toBeVisible({ timeout: 15000 });
  return { email, password, token: session.access_token as string };
}

async function openSelectedRoute(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) < 600)
    await page.setViewportSize({ width: 360, height: 820 });
  await register(page);
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
  await page.getByRole('button', { name: '일정으로 계획', exact: true }).click();
  for (const [label, query, place] of [
    ['출발지', '한강대로 40', '서울역'],
    ['도착지', '서울시', '서울시청'],
  ]) {
    const input = page.getByRole('textbox', { name: label, exact: true });
    await input.fill(query);
    const suggestion = page.getByRole('button', {
      name: label + '로 ' + place + ' 선택',
      exact: true,
    });
    await suggestion.click();
    await expect(input).toHaveValue(place);
    await expect(suggestion).toHaveCount(0);
  }
}

test('foreground route polling coalesces clicks, refreshes in ten seconds and pauses on quota', async ({
  page,
}) => {
  await openSelectedRoute(page);
  let attempts = 0;
  await page.route('**/api/v1/routes', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts++;
    if (attempts === 3) {
      await route.fulfill({
        status: 429,
        headers: { 'Access-Control-Allow-Origin': '*' },
        json: { error: { code: 'quota', message: '호출 한도에 도달했어요.' } },
      });
      return;
    }
    await route.continue();
  });
  const start = new Date();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 2000));
  const calculate = page.getByRole('button', { name: '서버 경로 시간 적용', exact: true });
  await calculate.click();
  const reading = page.getByText(/예시 경로 · .* km · .*분/);
  await expect(reading).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await calculate.click();
  await page.clock.fastForward(9_999);
  expect(attempts).toBe(1);
  await page.clock.fastForward(1);
  await expect.poll(() => attempts).toBe(2);
  await expect(calculate).toBeEnabled();
  await page.clock.fastForward(10_000);
  await expect(
    page.getByText(/호출 한도에 도달했어요.*자동 갱신을 멈췄어요/).first(),
  ).toBeVisible();
  await expect(reading).toBeVisible();
  await page.clock.fastForward(600_000);
  expect(attempts).toBe(3);
});

test('changing a confirmed destination ignores the old reply and leaving a route stops further calls', async ({
  page,
}) => {
  await openSelectedRoute(page);
  await page.clock.install();
  let release!: () => void;
  const firstMayReturn = new Promise<void>((resolve) => {
    release = resolve;
  });
  let oldHandled!: () => void;
  const oldFinished = new Promise<void>((resolve) => {
    oldHandled = resolve;
  });
  let attempts = 0;
  await page.route('**/api/v1/routes', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (++attempts === 1) {
      const response = await route.fetch();
      await firstMayReturn;
      try {
        await route.fulfill({ response });
      } catch {
        /* The old request was cancelled. */
      } finally {
        oldHandled();
      }
      return;
    }
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }).click();
    await expect.poll(() => attempts).toBe(1);
    await page.getByRole('textbox', { name: '도착지', exact: true }).fill('강남역');
    await page.getByRole('button', { name: '도착지 검색', exact: true }).click();
    await page.getByRole('button', { name: '도착지로 강남역 선택', exact: true }).click();
    await expect.poll(() => attempts).toBe(2);
    const reading = page.getByText(/예시 경로 · .* km · .*분/);
    await expect(reading).toBeVisible();
    const newReading = await reading.innerText();
    release();
    await oldFinished;
    await expect(reading).toHaveText(newReading);
    await page.getByRole('button', { name: '뒤로', exact: true }).first().click();
    await expect(
      page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }),
    ).toHaveCount(0);
    await page.clock.fastForward(610_000);
    expect(attempts).toBe(2);
  } finally {
    release();
  }
});

test('DriveMate opens the in-app road map, follows GPS, and discards a trip on request', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 37.5547, longitude: 126.9726, accuracy: 5 });
  await openSelectedRoute(page);
  await page.getByRole('button', { name: '계획 저장하고 확인', exact: true }).click();
  const before = await page.evaluate(
    () => JSON.parse(localStorage.getItem('@drivemate/state:v1')!).trips.length,
  );
  await page.clock.install();
  await page.evaluate(() => {
    Object.defineProperty(navigator.geolocation, 'watchPosition', {
      configurable: true,
      value: (accept: PositionCallback) => {
        const publish = () =>
          accept({
            timestamp: Date.now(),
            coords: { latitude: 37.5547, longitude: 126.9726, accuracy: 5 },
          } as GeolocationPosition);
        window.addEventListener('navigation-test-fix', publish);
        publish();
        return 1;
      },
    });
  });
  let requests = 0;
  await page.route('**/api/v1/routes', async (request) => {
    requests++;
    if (requests === 2) {
      await request.fulfill({
        status: 429,
        json: { error: { code: 'provider_rate_limited', message: '요청 한도' } },
      });
      return;
    }
    const response = await request.fetch();
    const route = await response.json();
    route.source = 'live';
    route.guides = [
      { ...route.geometry[1], type: 2, instruction: '시청 방면으로 우회전', distance_m: 1000 },
      { ...route.geometry.at(-1), type: 101, instruction: '목적지', distance_m: 1400 },
    ];
    await request.fulfill({ response, json: route });
  });
  await page.getByRole('button', { name: /출발하기$/ }).click();
  await expect(page.locator('iframe[title="DriveMate 경로 지도"]')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: '시청 방면으로 우회전', exact: true }),
  ).toBeVisible();
  for (let i = 0; i < 4; i++) {
    await page.clock.fastForward(25_000);
    await page.evaluate(() => window.dispatchEvent(new Event('navigation-test-fix')));
  }
  expect(requests).toBe(1);
  await page.clock.fastForward(21_000);
  await expect(page.getByText(/마지막으로 받은 경로를 표시하고 있어요/)).toBeVisible();
  expect(requests).toBe(2);
  await page.clock.fastForward(150_000);
  await page.evaluate(() => window.dispatchEvent(new Event('navigation-test-fix')));
  await expect(
    page.getByRole('heading', { name: '시청 방면으로 우회전', exact: true }),
  ).toBeVisible();
  expect(requests).toBe(2);
  await page.getByRole('button', { name: '안내 종료', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: '이번 주행을 기록으로 남길까요?', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '저장하지 않고 종료', exact: true }).click();
  await expect(page.getByRole('button', { name: '앱에서 길안내 시작', exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem('@drivemate/state:v1')!);
        return [saved.activeTrip, saved.trips.length];
      }),
    )
    .toEqual([null, before]);
});

test('saved route polling ignores GPS observations and stops after navigation', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  await openSelectedRoute(page);
  let attempts = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/routes' && request.method() === 'POST')
      attempts++;
  });
  await page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }).click();
  await expect(page.getByText(/예시 경로 · .* km · .*분/)).toBeVisible();
  await page.getByRole('button', { name: '계획 저장하고 확인', exact: true }).click();
  const refresh = page.getByRole('button', { name: '경로 시간 갱신', exact: true });
  await expect(refresh).toBeVisible();
  expect(attempts).toBe(1);
  await page.clock.install();
  await refresh.click();
  await expect(page.getByText(/예시 경로 · 마지막 계산/)).toBeVisible();
  expect(attempts).toBe(2);
  // Deliver successful browser GPS fixes to the real recorder without a device or a route API call.
  await page.evaluate(() => {
    const listeners = new EventTarget();
    const callbacks = new Map<number, EventListener>();
    let next = 0;
    Object.defineProperties(navigator.geolocation, {
      watchPosition: {
        configurable: true,
        value: (success: PositionCallback) => {
          const id = ++next;
          const listener: EventListener = (event) => {
            const accuracy = (event as CustomEvent<number>).detail;
            success({
              timestamp: Date.now(),
              coords: {
                latitude: 37.566,
                longitude: 126.978,
                accuracy,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
              },
            } as GeolocationPosition);
          };
          callbacks.set(id, listener);
          listeners.addEventListener('fix', listener);
          return id;
        },
      },
      clearWatch: {
        configurable: true,
        value: (id: number) => {
          const listener = callbacks.get(id);
          if (listener) listeners.removeEventListener('fix', listener);
          callbacks.delete(id);
        },
      },
    });
    window.addEventListener('test-gps-fix', (event) =>
      listeners.dispatchEvent(
        new CustomEvent('fix', { detail: (event as CustomEvent<number>).detail }),
      ),
    );
  });
  await page.getByRole('button', { name: '길안내 없이 기록', exact: true }).click();
  await expect(page.getByText('GPS 측정 중', { exact: true })).toBeVisible();
  for (const accuracy of [5, 7, 9]) {
    await page.evaluate(
      (metres) => window.dispatchEvent(new CustomEvent('test-gps-fix', { detail: metres })),
      accuracy,
    );
    await expect(page.getByText(`약 ${accuracy}m`, { exact: true })).toBeVisible();
  }
  expect(attempts).toBe(2);
  await page.clock.fastForward(10_000);
  await expect.poll(() => attempts).toBe(3);
  await page.getByRole('button', { name: '출발 알림 관리', exact: true }).click();
  await expect(refresh).toBeHidden();
  await page.clock.fastForward(610_000);
  expect(attempts).toBe(3);
});

async function openServiceAccount(page: Page, baseURL: string, successfulRegistration = false) {
  const origin = 'https://drivemate-login.test';
  const calls: string[] = [];
  if ((page.viewportSize()?.width ?? 1440) < 600) {
    await page.setViewportSize({ width: 360, height: 800 });
  }
  await page.route(`${origin}/**`, async (route) => {
    const requested = new URL(route.request().url());
    const response = await page.request.get(`${baseURL}${requested.pathname}${requested.search}`);
    await route.fulfill({ response });
  });
  await page.route('**/api/v1/**', async (route) => {
    const requested = new URL(route.request().url());
    expect(requested.origin).toBe(origin);
    // This password-account fixture explicitly disables Google sign-in; the availability
    // read is independent of the account actions asserted below.
    if (requested.pathname === '/api/v1/auth/google/status' && route.request().method() === 'GET') {
      await route.fulfill({ status: 200, json: { configured: false } });
      return;
    }
    if (requested.pathname === '/api/v1/auth/session/bind') {
      expect(route.request().headers().authorization).toBe(
        'Bearer synthetic-service-session-token',
      );
      await route.fulfill({ status: 404, json: { error: { code: 'unsupported' } } });
      return;
    }
    // The public reference catalog is read on mount, independently of account actions.
    if (
      requested.pathname !== '/api/v1/vehicle-catalog' &&
      !(requested.pathname === '/api/v1/integrations' && route.request().method() === 'GET')
    )
      calls.push(requested.pathname);
    if (requested.pathname.endsWith('/auth/login')) {
      await route.fulfill({
        status: 401,
        json: { error: { code: 'invalid_credentials', message: '확인 필요' } },
      });
    } else if (requested.pathname.endsWith('/auth/register')) {
      await route.fulfill(
        successfulRegistration
          ? {
              status: 201,
              json: {
                access_token: 'synthetic-service-session-token',
                token_type: 'bearer',
                user: { id: 'synthetic-service-user', email: 'service-user@example.test' },
                expires_at: new Date(Date.now() + 3_600_000).toISOString(),
              },
            }
          : { status: 403, json: { error: { code: 'email_reserved', message: '확인 필요' } } },
      );
    } else if (requested.pathname.endsWith('/auth/password')) {
      expect(route.request().headers().authorization).toBe(
        'Bearer synthetic-service-session-token',
      );
      const body = route.request().postDataJSON();
      expect(body.new_password).toBe('synthetic-new-password');
      await route.fulfill(
        body.current_password === 'synthetic-service-password'
          ? { status: 200, json: { ok: true, reauthentication_required: true } }
          : {
              status: 400,
              json: {
                error: {
                  code: 'invalid_current_password',
                  message: '현재 비밀번호를 확인해 주세요.',
                },
              },
            },
      );
    } else if (requested.pathname.endsWith('/integrations')) {
      await route.fulfill({
        status: 200,
        json: {
          provider_mode: 'live',
          providers: {
            kakao: {
              mode: 'live',
              configured: true,
              connected: false,
              live_verified: true,
              auth_type: 'api_key',
              requires_user_consent: false,
              reason: 'verified',
              capabilities: {
                places: {
                  configured: true,
                  live_verified: true,
                  last_verified_at: '2026-11-04T12:00:00Z',
                },
                routes: { configured: true, live_verified: false, last_verified_at: null },
              },
            },
            google_calendar: {
              mode: 'live',
              configured: false,
              connected: false,
              live_verified: false,
            },
            hyundai: {
              mode: 'live',
              configured: false,
              connected: false,
              live_verified: false,
              reason: 'implementation_pending',
            },
          },
        },
      });
    } else if (requested.pathname.endsWith('/auth/logout')) {
      await route.fulfill({ status: 200, json: { ok: true } });
    } else {
      await route.fulfill({
        status: 503,
        json: { error: { code: 'synthetic_unavailable', message: '예시 미연결' } },
      });
    }
  });
  await page.goto(origin);
  await page.getByRole('button', { name: '이메일로 로그인', exact: true }).click();
  return { calls, origin };
}

async function openNewAccountSettings(page: Page) {
  await expect(page.getByRole('heading', { name: '내 차 등록' })).toBeVisible();
  await page.getByRole('button', { name: '뒤로', exact: true }).click();
  await page.getByRole('button', { name: '계정 및 설정', exact: true }).click();
}

test('HTTPS service account hides server settings and explains account-specific login errors', async ({
  page,
  baseURL,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('@drivemate/backend-url:v1', 'http://127.0.0.1:18085');
  });
  const { calls } = await openServiceAccount(page, baseURL!);
  await expect(page.getByRole('heading', { name: '로그인', exact: true })).toBeVisible();
  await expect(
    page.getByText(
      '기존 DriveMate 계정은 아래 이메일·비밀번호로 로그인한 뒤 Google 계정을 연결할 수 있어요.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Google로 시작하기', exact: true })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: '백엔드 서버 주소', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '서버 설정 펼치기', exact: true })).toHaveCount(0);
  expect(calls).toEqual([]);
  await page
    .getByRole('textbox', { name: 'DriveMate 계정 이메일', exact: true })
    .fill('service-user@example.test');
  await page
    .getByLabel('DriveMate 계정 비밀번호', { exact: true })
    .fill('synthetic-service-password');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(
    page.getByText(
      'DriveMate에 가입한 이메일과 비밀번호를 확인해 주세요. 로컬 PC 계정은 자동으로 연결되지 않아요.',
      { exact: true },
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: '회원가입으로 전환', exact: true }).click();
  await page.getByRole('button', { name: '회원가입', exact: true }).click();
  await expect(
    page.getByText(
      '이 이메일은 별도 계정 설정이 필요해요. 운영자에게 최초 로그인 안내를 요청해 주세요.',
      { exact: true },
    ),
  ).toBeVisible();
  expect(calls).toEqual(['/api/v1/auth/login', '/api/v1/auth/register']);
});

test('HTTPS service account registration preserves session and logout behavior without storing credentials', async ({
  page,
  baseURL,
}) => {
  const { calls } = await openServiceAccount(page, baseURL!, true);
  await page
    .getByRole('textbox', { name: 'DriveMate 계정 이메일', exact: true })
    .fill('service-user@example.test');
  await page
    .getByLabel('DriveMate 계정 비밀번호', { exact: true })
    .fill('synthetic-service-password');
  await page.getByRole('button', { name: '회원가입으로 전환', exact: true }).click();
  await page.getByRole('button', { name: '회원가입', exact: true }).click();
  await openNewAccountSettings(page);
  await expect(page.getByText('service-user@example.test', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '백엔드 서버 주소', exact: true })).toHaveCount(0);
  const saved = await page.evaluate(() => JSON.stringify(localStorage));
  expect(saved).not.toContain('synthetic-service-session-token');
  expect(saved).not.toContain('synthetic-service-password');
  await expect(page.getByText('Google 캘린더', { exact: true })).toBeVisible();
  await expect(
    page.getByText('캘린더 연결을 사용할 수 없어요. 잠시 후 다시 확인해 주세요.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: '외부 연동 준비 상태 확인', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText('서버 설정 준비됨 · 계정 연결 전', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await expect.poll(() => calls).toEqual(['/api/v1/auth/register', '/api/v1/auth/logout']);
});

test('HTTPS service account password change validates confirmation and returns to login after success', async ({
  page,
  baseURL,
}) => {
  const { calls } = await openServiceAccount(page, baseURL!, true);
  await page
    .getByRole('textbox', { name: 'DriveMate 계정 이메일', exact: true })
    .fill('service-user@example.test');
  await page
    .getByLabel('DriveMate 계정 비밀번호', { exact: true })
    .fill('synthetic-service-password');
  await page.getByRole('button', { name: '회원가입으로 전환', exact: true }).click();
  await page.getByRole('button', { name: '회원가입', exact: true }).click();
  await openNewAccountSettings(page);
  await page.getByRole('button', { name: /^계정 보안(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '비밀번호 변경', exact: true }).click();
  await page.getByLabel('현재 비밀번호', { exact: true }).fill('synthetic-wrong-password');
  await page.getByLabel('새 비밀번호', { exact: true }).fill('synthetic-new-password');
  await page.getByLabel('새 비밀번호 확인', { exact: true }).fill('synthetic-mismatch');
  await page.getByRole('button', { name: '비밀번호 변경 확정', exact: true }).click();
  await expect(
    page.getByText('새 비밀번호와 확인 입력이 일치하지 않아요.', { exact: true }),
  ).toBeVisible();
  expect(calls).toEqual(['/api/v1/auth/register']);
  await page.getByLabel('새 비밀번호 확인', { exact: true }).fill('synthetic-new-password');
  await page.getByRole('button', { name: '비밀번호 변경 확정', exact: true }).click();
  await expect(page.getByText('현재 비밀번호를 확인해 주세요.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible();
  await page.getByLabel('현재 비밀번호', { exact: true }).fill('synthetic-service-password');
  await page.getByRole('button', { name: '비밀번호 변경 확정', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await expect(
    page.getByText(
      '비밀번호를 변경했어요. 모든 기기에서 로그아웃되었으니 새 비밀번호로 로그인해 주세요.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await expect(page.getByLabel('현재 비밀번호', { exact: true })).toHaveCount(0);
  const saved = await page.evaluate(() => JSON.stringify(localStorage));
  expect(saved).not.toContain('synthetic-new-password');
  expect(saved).not.toContain('synthetic-service-session-token');
  expect(calls).toEqual([
    '/api/v1/auth/register',
    '/api/v1/auth/password',
    '/api/v1/auth/password',
    '/api/v1/auth/logout',
  ]);
});

test('real local account stores a revisioned backup, restores after confirmation, and never persists a bearer', async ({
  page,
}) => {
  const credentials = await register(page);
  await expect(page.getByText('Google 캘린더', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Google 캘린더 연결하기', exact: true }),
  ).toHaveCount(0);
  if ((await page.getByRole('button', { name: '서버 백업 확인', exact: true }).count()) === 0)
    await page.getByRole('button', { name: /^데이터 관리(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '서버 백업 확인', exact: true }).click();
  await expect(
    page.getByText('이 계정에는 아직 서버 백업이 없어요.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '현재 기기 데이터를 서버에 저장', exact: true }).click();
  await page.getByRole('button', { name: '서버에 저장 확정', exact: true }).click();
  await expect(page.getByText('서버 백업 버전 1에 저장했어요.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^출발·알림 설정(?:\s|$)/ }).click();
  await page.getByRole('textbox', { name: '여유 시간 (분)', exact: true }).fill('25');
  await page.getByRole('button', { name: '기본 시간 저장', exact: true }).click();
  await page.getByRole('button', { name: '서버 백업을 기기에 복원', exact: true }).click();
  await expect(
    page.getByText('서버 백업으로 현재 기기 데이터를 바꿀까요?', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '기기에 복원 확정', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '여유 시간 (분)', exact: true })).toHaveValue(
    '10',
  );
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  expect(storage).not.toContain('access_token');
  expect(storage).not.toContain(credentials.token);
  expect(storage).not.toContain(credentials.password);
  const restore = page.waitForResponse((r) => r.url().endsWith('/auth/session/resume'));
  await page.reload();
  expect((await restore).status()).toBe(200);
  await expect(page.getByText(credentials.email, { exact: true })).toBeVisible();
  if ((await page.getByRole('button', { name: '서버 백업 확인', exact: true }).count()) === 0)
    await page.getByRole('button', { name: /^데이터 관리(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '서버 백업 확인', exact: true }).click();
  await expect(page.getByText(/서버 버전 1 · 차량 3대/)).toBeVisible();
  await page.getByRole('button', { name: '로컬 서버 로그아웃', exact: true }).click();
  await expect(page.getByRole('button', { name: '로컬 서버 로그인', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '로컬 서버 로그인', exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('@drivemate/session:v1'))).toBeNull();
});

test('another browser launch revalidates the stored account and rejects a revoked session', async ({
  browser,
  page,
  baseURL,
}) => {
  const credentials = await register(page);
  const state = await page.context().storageState();
  const cookie = state.cookies.find((entry) => entry.name === 'drivemate_session');
  expect(cookie).toMatchObject({
    httpOnly: true,
    sameSite: 'Strict',
    path: '/api/v1/auth/session/resume',
  });
  expect(cookie?.value).not.toBe(credentials.token);
  const second = await browser.newContext({ storageState: state, baseURL });
  try {
    const next = await second.newPage();
    await localBrowserNetworkOnly(second);
    const url = page.url();
    await next.goto(url);
    await expect(next.getByText(credentials.email, { exact: true })).toBeVisible();
    const revoke = await next.request.post(backendUrl + '/api/v1/auth/logout', {
      headers: { Authorization: 'Bearer ' + credentials.token },
    });
    expect(revoke.ok()).toBeTruthy();
    await next.reload();
    await expect(next.getByRole('button', { name: '로컬 서버 로그인', exact: true })).toBeVisible();
    expect(await next.evaluate(() => localStorage.getItem('@drivemate/session:v1'))).toBeNull();
  } finally {
    await second.close();
  }
});

test('real mock providers import timed and all-day events, calculate selected coordinates, and preserve source labels', async ({
  page,
}) => {
  await register(page);
  await page.getByRole('tab', { name: '내 차', exact: true }).click();
  await page.getByRole('button', { name: '차량 정보 수정', exact: true }).click();
  await page.getByRole('button', { name: /^차량 연동 상태(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '서버 예시 차량 상태 확인', exact: true }).click();
  await expect(page.getByText('예시 차량 · 현대 계정 연결 안 됨', { exact: true })).toBeVisible();
  await expect(page.getByText(/관측 시각의 시간대가 확인되지 않았어요/)).toBeVisible();
  await page.getByRole('button', { name: '뒤로', exact: true }).click();
  const vehicleSummary = page
    .getByRole('button', { name: / · 차량 선택$/ })
    .locator('..')
    .locator('..');
  await expect(vehicleSummary.getByTestId('vehicle-odometer')).toHaveText('48,250');
  await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
  await page.getByRole('button', { name: '일정으로 계획', exact: true }).click();
  await page.getByRole('button', { name: '캘린더 일정 새로고침', exact: true }).click();
  await expect(page.getByText('서버 예시 일정 · Google 연결 안 됨', { exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: '[예시] 프로젝트 자료 정리 일정 선택', exact: true })
    .click();
  await expect(page.getByRole('textbox', { name: '도착 시간 · 24시간', exact: true })).toHaveValue(
    '',
  );
  await expect(
    page.getByText('종일 일정이에요. 실제 도착 시간을 직접 입력해 주세요.', { exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: '[예시] 온라인 회의 · 장소 없음 일정 선택', exact: true })
    .click();
  await expect(page.getByRole('textbox', { name: '도착지', exact: true })).toHaveValue('');
  await page
    .getByRole('button', { name: '[예시] 조별 프로젝트 회의 일정 선택', exact: true })
    .click();
  await expect(page.getByRole('textbox', { name: '도착지', exact: true })).toHaveValue('서울시청');
  await page.getByRole('textbox', { name: '출발지', exact: true }).fill('없는 장소 이름');
  await page.getByRole('button', { name: '출발지 검색', exact: true }).click();
  await expect(
    page.getByText('검색 결과가 없어요. 장소 이름을 확인해 주세요.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('textbox', { name: '출발지', exact: true }).fill('서울역');
  await page.getByRole('button', { name: '출발지 검색', exact: true }).click();
  await page.getByRole('button', { name: '출발지로 서울역 선택', exact: true }).click();
  await page.getByRole('button', { name: '도착지 검색', exact: true }).click();
  await page.getByRole('button', { name: '도착지로 서울시청 선택', exact: true }).click();
  await page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }).click();
  await expect(page.getByText(/예시 경로 · .* km · .*분/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: '예상 운전 시간 (분)', exact: true })).toHaveValue(
    '8',
  );
  await page.getByRole('textbox', { name: '출발지', exact: true }).fill('서울역 다른 출구');
  await page.getByRole('button', { name: '계획 저장하고 확인', exact: true }).click();
  await expect(page.getByRole('heading', { name: '일정으로 계획', exact: true })).toBeVisible();
  await expect(
    page
      .getByText(
        '경로 계산 후 장소나 시간이 바뀌었어요. 경로를 다시 계산하거나 예상 운전 시간을 직접 입력해 주세요.',
        { exact: true },
      )
      .first(),
  ).toBeVisible();
  await page.getByRole('textbox', { name: '출발지', exact: true }).fill('서울역');
  await expect(
    page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: '출발지로 서울역 선택', exact: true }).click();
  await page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }).click();
  await expect(page.getByText(/예시 경로 · .* km · .*분/)).toBeVisible();
  // Only this place response is controlled: same label, different identity and coordinates.
  // Route calculations before and after the check still use the real mock-mode backend.
  await page.route(
    (url) => url.pathname === '/api/v1/places',
    async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.places[0] = {
        ...payload.places[0],
        id: 'same-name-other-coordinate',
        longitude: 126.9784,
        latitude: 37.5666,
        address: '동일한 이름의 다른 장소 테스트',
      };
      await route.fulfill({ response, json: payload });
    },
    { times: 1 },
  );
  await page.getByRole('button', { name: '출발지 검색', exact: true }).click();
  await page.getByRole('button', { name: '출발지로 서울역 선택', exact: true }).click();
  await page.getByRole('button', { name: '계획 저장하고 확인', exact: true }).click();
  await expect(page.getByRole('heading', { name: '일정으로 계획', exact: true })).toBeVisible();
  await expect(
    page
      .getByText(
        '경로 계산 후 장소나 시간이 바뀌었어요. 경로를 다시 계산하거나 예상 운전 시간을 직접 입력해 주세요.',
        { exact: true },
      )
      .first(),
  ).toBeVisible();
  await page.getByRole('button', { name: '출발지 검색', exact: true }).click();
  await page.getByRole('button', { name: '출발지로 서울역 선택', exact: true }).click();
  await page.getByRole('button', { name: '서버 경로 시간 적용', exact: true }).click();
  await expect(page.getByText(/예시 경로 · .* km · .*분/)).toBeVisible();
  await page.getByRole('button', { name: '계획 저장하고 확인', exact: true }).click();
  await expect(page.getByText('예시 일정 또는 경로', { exact: true })).toBeVisible();
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('@drivemate/state:v1')!),
  );
  expect(stored.plans[0].source).toBe('sample');
  expect(stored.plans[0].distanceKm).toBeGreaterThan(0);
  expect(stored.vehicles[0].odometerKm).toBe(48250);
});

test('real backend rejects stale snapshot upload without replacing either copy', async ({
  page,
  request,
}) => {
  const credentials = await register(page);
  await expect(page.getByText('Google 캘린더', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Google 캘린더 연결하기', exact: true }),
  ).toHaveCount(0);
  if ((await page.getByRole('button', { name: '서버 백업 확인', exact: true }).count()) === 0)
    await page.getByRole('button', { name: /^데이터 관리(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '서버 백업 확인', exact: true }).click();
  await expect(
    page.getByText('이 계정에는 아직 서버 백업이 없어요.', { exact: true }),
  ).toBeVisible();
  const login = await request.post(`${backendUrl}/api/v1/auth/login`, {
    data: { email: credentials.email, password: credentials.password },
  });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  const { parsed } = readLocalSnapshot(
    await page.evaluate(() => localStorage.getItem('@drivemate/state:v1')!),
  );
  expect(parsed.ok).toBeTruthy();
  if (!parsed.ok) throw new Error(parsed.error);
  const state = parsed.state;
  state.settings.walkMinutes = 17;
  const concurrent = await request.put(`${backendUrl}/api/v1/state`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
    data: { expected_revision: 0, state },
  });
  expect(concurrent.ok()).toBeTruthy();
  await page.getByRole('button', { name: '현재 기기 데이터를 서버에 저장', exact: true }).click();
  const conflictResponse = page.waitForResponse(
    (response) => response.url().endsWith('/api/v1/state') && response.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: '서버에 저장 확정', exact: true }).click();
  expect((await conflictResponse).status()).toBe(409);
  const preserved = await request.get(`${backendUrl}/api/v1/state`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  expect((await preserved.json()).state.settings.walkMinutes).toBe(17);
  await expect(
    page.getByRole('button', { name: '현재 기기 데이터를 서버에 저장', exact: true }),
  ).toHaveCount(0);
  if ((await page.getByRole('button', { name: '서버 백업 확인', exact: true }).count()) === 0)
    await page.getByRole('button', { name: /^데이터 관리(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '서버 백업 확인', exact: true }).click();
  await expect(page.getByText(/서버 버전 1 · 차량 3대/)).toBeVisible();
});

test('revoked server session requires fresh login and preserves device data', async ({
  page,
  request,
}) => {
  const credentials = await register(page);
  const result = await request.post(`${backendUrl}/api/v1/auth/logout`, {
    headers: { Authorization: `Bearer ${credentials.token}` },
  });
  expect(result.ok()).toBeTruthy();
  if ((await page.getByRole('button', { name: '서버 백업 확인', exact: true }).count()) === 0)
    await page.getByRole('button', { name: /^데이터 관리(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '서버 백업 확인', exact: true }).click();
  await expect(
    page.getByText(
      '서버 세션이 만료되거나 해제됐어요. 기기 기록은 유지돼요. 다시 로그인해 주세요.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '로컬 서버 로그인', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '서버 백업 확인', exact: true })).toHaveCount(0);
  const state = await page.evaluate(() => JSON.parse(localStorage.getItem('@drivemate/state:v1')!));
  expect(state.vehicles).toHaveLength(3);
});

for (const delayed of [false, true]) {
  test(`calendar ${delayed ? 'late responses' : 'cached results'} cannot cross a revoked account session`, async ({
    page,
    request,
  }) => {
    const credentials = await register(page);
    await page.getByRole('tab', { name: '이동 계획', exact: true }).click();
    await page.getByRole('button', { name: '일정으로 계획', exact: true }).click();
    let releaseResponse: (() => void) | undefined;
    let responseReady: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      responseReady = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/v1/calendar/events',
      async (route) => {
        const response = await route.fetch();
        const payload = await response.json();
        payload.events[0].title = '[예시] 이전 계정의 일정';
        if (delayed)
          await new Promise<void>((resolve) => {
            releaseResponse = resolve;
            responseReady?.();
          });
        await route.fulfill({ response, json: payload });
      },
      { times: 1 },
    );
    await page.getByRole('button', { name: '캘린더 일정 새로고침', exact: true }).click();
    if (delayed) await ready;
    else
      await expect(
        page.getByRole('button', { name: '[예시] 이전 계정의 일정 일정 선택', exact: true }),
      ).toBeVisible();
    const revoked = await request.post(`${backendUrl}/api/v1/auth/logout`, {
      headers: { Authorization: `Bearer ${credentials.token}` },
    });
    expect(revoked.ok()).toBeTruthy();
    await page.getByRole('textbox', { name: '출발지', exact: true }).fill('서울역');
    await page.getByRole('button', { name: '출발지 검색', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '설정에서 로컬 서버 연결', exact: true }),
    ).toBeVisible();
    if (delayed) {
      const finished = page.waitForResponse((response) =>
        response.url().includes('/api/v1/calendar/events'),
      );
      releaseResponse?.();
      await finished;
    }
    await expect(
      page.getByRole('button', { name: '[예시] 이전 계정의 일정 일정 선택', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '캘린더 일정 새로고침', exact: true }),
    ).toBeDisabled();
  });
}
