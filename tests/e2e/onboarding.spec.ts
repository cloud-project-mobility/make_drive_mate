import { localBrowserNetworkOnly } from './localNetworkOnly';
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await localBrowserNetworkOnly(context);
});

const origin = 'https://drivemate-onboarding.test';
const email = 'onboarding-driver@example.test';
const password = 'synthetic-onboarding-password';

async function mockService(page: Page, baseURL: string, rejectFirstVehicle = false) {
  if ((page.viewportSize()?.width ?? 1440) < 600)
    await page.setViewportSize({ width: 360, height: 800 });
  const accounts: string[] = [];
  const vehicles: Record<string, unknown>[] = [];
  await page.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await page.request.get(`${baseURL}${url.pathname}${url.search}`);
    await route.fulfill({ response });
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    expect(url.origin).toBe(origin);
    if (url.pathname === '/api/v1/auth/google/status') {
      await route.fulfill({ json: { configured: true } });
      return;
    }
    if (/\/auth\/(register|login)$/.test(url.pathname)) {
      accounts.push(url.pathname);
      expect(request.postDataJSON()).toEqual({ email, password });
      await route.fulfill({
        status: url.pathname.endsWith('register') ? 201 : 200,
        json: {
          access_token: 'synthetic-onboarding-session',
          token_type: 'bearer',
          user: { id: 'synthetic-onboarding-user', email },
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        },
      });
    } else if (url.pathname.startsWith('/api/v1/vehicles/') && request.method() === 'PUT') {
      expect(request.headers().authorization).toBe('Bearer synthetic-onboarding-session');
      const vehicle = request.postDataJSON();
      vehicles.push(vehicle);
      await route.fulfill(
        rejectFirstVehicle && vehicles.length === 1
          ? {
              status: 503,
              json: { error: { code: 'synthetic_save_failed', message: '합성 서버 저장 실패' } },
            }
          : { status: 200, json: { vehicle } },
      );
    } else {
      await route.fulfill({
        status: 503,
        json: {
          error: { code: 'synthetic_unavailable', message: '합성 검사에서 사용하지 않는 연결' },
        },
      });
    }
  });
  await page.goto(origin);
  return { accounts, vehicles };
}

async function enterAccount(page: Page, mode: 'register' | 'login') {
  await page
    .getByRole('button', {
      name: mode === 'register' ? '계정 만들기' : '이메일로 로그인',
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/\/settings\?onboarding=1&mode=/);
  await expect(page.getByRole('button', { name: '기기 데이터 초기화', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: '기기 설정 보기', exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'DriveMate 계정 이메일', exact: true }).fill(email);
  await page.getByLabel('DriveMate 계정 비밀번호', { exact: true }).fill(password);
}

test('account registration is followed by one vehicle step and only successful server saves enter device state', async ({
  page,
  baseURL,
}, testInfo) => {
  const { accounts, vehicles } = await mockService(page, baseURL!, true);
  await expect(page.getByRole('heading', { name: 'DriveMate', exact: true })).toBeVisible();
  await expect(page.getByText('차량 가격 및 일정 관리', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Google로 계속하기' })).toBeEnabled();
  await expect(page.getByTestId('start-demo')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('signed-out.png') });
  await enterAccount(page, 'register');
  await page.getByLabel('DriveMate 계정 비밀번호', { exact: true }).fill('short');
  await page.getByRole('button', { name: '회원가입', exact: true }).click();
  await expect(
    page.getByText('새 계정은 10자 이상의 비밀번호를 입력해 주세요.', { exact: true }),
  ).toBeVisible();
  expect(accounts).toEqual([]);
  await page.getByLabel('DriveMate 계정 비밀번호', { exact: true }).fill(password);
  await page.getByRole('button', { name: '회원가입', exact: true }).click();
  await expect(page).toHaveURL(/\/vehicle\?onboarding=1$/);
  expect(accounts).toEqual(['/api/v1/auth/register']);
  await page.getByRole('button', { name: '수기로 작성', exact: true }).click();
  await expect(
    page.getByText('등록하면 로그인한 계정에도 저장돼요.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '등록하고 시작하기', exact: true }).click();
  await expect(page.getByText('차량 이름을 입력해 주세요.', { exact: true })).toBeVisible();
  expect(vehicles).toEqual([]);
  await page.getByRole('textbox', { name: '차량 이름', exact: true }).fill('온보딩 차량');
  await page
    .getByRole('textbox', { name: '제조사 · 모델 · 연식', exact: true })
    .fill('현대 쏘나타 2023');
  await page.getByRole('textbox', { name: '현재 누적 주행거리 (km)', exact: true }).fill('12345');
  await page.getByRole('button', { name: '등록하고 시작하기', exact: true }).click();
  await expect(page.getByText('합성 서버 저장 실패', { exact: true })).toBeVisible();
  const readState = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('@drivemate/state:v1')!));
  expect((await readState()).vehicles).toEqual([]);
  await page.getByRole('button', { name: '등록하고 시작하기', exact: true }).click();
  await expect(page).toHaveURL(origin + '/');
  await expect(page.getByRole('button', { name: '온보딩 차량 · 차량 선택' })).toBeVisible();
  await expect(page.getByTestId('google-sign-in')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('signed-in.png') });
  expect(vehicles).toHaveLength(2);
  expect(vehicles[0].id).toBe(vehicles[1].id);
  await expect.poll(async () => (await readState()).vehicles.length).toBe(1);
  expect((await readState()).vehicles[0]).toMatchObject({
    name: '온보딩 차량',
    model: '현대 쏘나타 2023',
    odometerKm: 12345,
    powertrain: 'ICE',
  });
  const storage = await page.evaluate(() => JSON.stringify({ localStorage, sessionStorage }));
  expect(storage).not.toContain(password);
  expect(storage).not.toContain('synthetic-onboarding-session');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
});

for (const mode of ['sample', 'owner'] as const) {
  test(`Hyundai registration uses the server-selected ${mode} identity and opens the registered garage`, async ({
    page,
    baseURL,
  }) => {
    await mockService(page, baseURL!);
    const requested: string[] = [];
    const vehicle = {
      id: 'linked-vehicle',
      name: mode === 'sample' ? '현대 샘플 차량' : '계정의 현대 차량',
      model: '아이오닉 5',
      powertrain: 'EV',
      odometerKm: 12345,
      createdAt: '2026-11-07T00:00:00Z',
    };
    await page.route(/\/api\/v1\/(?:vehicles\/hyundai-|integrations\/hyundai\/)/, async (route) => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
      requested.push(path);
      expect(route.request().headers().authorization).toBe('Bearer synthetic-onboarding-session');
      if (path === '/vehicles/hyundai-registration') return route.fulfill({ json: { mode } });
      if (mode === 'owner' && path === '/integrations/hyundai/vehicles')
        return route.fulfill({
          json: {
            vehicles: [
              {
                id: 'owner-ref',
                name: vehicle.name,
                model: vehicle.model,
                powertrain: vehicle.powertrain,
              },
            ],
          },
        });
      if (mode === 'owner' && path === '/integrations/hyundai/vehicles/owner-ref/import') {
        expect(route.request().method()).toBe('POST');
        return route.fulfill({ json: { vehicle } });
      }
      expect(mode).toBe('sample');
      expect(route.request().method()).toBe('POST');
      const preview = path === '/vehicles/hyundai-sample/preview';
      expect(path).toBe(preview ? '/vehicles/hyundai-sample/preview' : '/vehicles/hyundai-sample');
      expect(new URL(route.request().url()).searchParams.get('powertrain')).toBe(
        preview ? 'ICE' : 'EV',
      );
      const status = {
        source: 'hyundai_sample',
        is_mock: true,
        is_sample: true,
        transport_verified: true,
        odometer_km: 12345,
        received_at: vehicle.createdAt,
        observed_at: null,
        powertrain: preview ? 'ICE' : 'EV',
        vehicle_profile_source: 'user_selected_app_category',
      };
      if (preview) {
        expect(route.request().postData()).toBeNull();
        return route.fulfill({ json: { status } });
      }
      expect(route.request().postDataJSON()).toEqual({ name: vehicle.name, model: vehicle.model });
      return route.fulfill({ json: { vehicle, status } });
    });
    await enterAccount(page, 'login');
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    async function registerVehicle() {
      await page.getByRole('button', { name: '현대 계정 연동', exact: true }).click();
      if (mode === 'sample') {
        await page
          .getByRole('button', { name: '현대 API로 차량 정보 불러오기', exact: true })
          .click();
        const mileage = page.getByRole('textbox', { name: '현재 누적 주행거리 (km)', exact: true });
        await expect(mileage).toHaveValue('12345');
        await expect(mileage).not.toBeEditable();
        await page.getByRole('textbox', { name: '차량 이름', exact: true }).fill(vehicle.name);
        await page.getByRole('button', { name: '차종 직접 입력', exact: true }).click();
        await page
          .getByRole('textbox', { name: '제조사 · 모델 · 연식', exact: true })
          .fill(vehicle.model);
        await page.getByText('전기차', { exact: true }).click();
        await page.getByRole('button', { name: /^(등록하고 시작하기|차량 등록하기)$/ }).click();
      } else {
        await page
          .getByRole('button', { name: vehicle.name + ' 가져와 등록', exact: true })
          .click();
      }
    }
    await registerVehicle();
    await expect(page.getByRole('tab', { name: '내 차', exact: true })).toBeVisible();
    await expect(page.getByText(vehicle.name, { exact: true }).first()).toBeVisible();
    expect(requested).toEqual(
      mode === 'sample'
        ? [
            '/vehicles/hyundai-registration',
            '/vehicles/hyundai-sample/preview',
            '/vehicles/hyundai-sample',
          ]
        : [
            '/vehicles/hyundai-registration',
            '/integrations/hyundai/vehicles',
            '/integrations/hyundai/vehicles/owner-ref/import',
          ],
    );
    await page.getByRole('tab', { name: '내 차', exact: true }).click();
    await page.getByRole('button', { name: '차량 등록', exact: true }).click();
    await registerVehicle();
    await expect(page).toHaveURL(origin + '/');
    const garage = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('@drivemate/state:v1')!),
    );
    expect(garage.vehicles).toHaveLength(1);
    expect(garage.selectedVehicleId).toBe(vehicle.id);
  });
}

test('an old server still allows manual registration without guessing the account mode', async ({
  page,
  baseURL,
}) => {
  await mockService(page, baseURL!);
  await enterAccount(page, 'login');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await page.getByRole('button', { name: '현대 계정 연동', exact: true }).click();
  await expect(page.getByRole('button', { name: '다시 확인', exact: true })).toBeVisible();
  await expect(page.getByText('현대 샘플 차량', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '수기로 작성', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '차량 이름', exact: true })).toBeVisible();
});

test('an owner completes consent in the Hyundai window and refreshes only their own vehicles', async ({
  page,
  baseURL,
  context,
}) => {
  await mockService(page, baseURL!);
  let confirmed = false;
  const consentUrl =
    'https://prd.kr-ccapi.hyundai.com/api/v1/user/oauth2/authorize?response_type=code&client_id=test&state=example&redirect_uri=https%3A%2F%2Fdrivemate-onboarding.test%2Fcallback';
  await context.route('https://prd.kr-ccapi.hyundai.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<button onclick="this.textContent=\'01234567\'">Test consent</button>',
    }),
  );
  await page.route('**/api/v1/vehicles/hyundai-registration', (route) =>
    route.fulfill({ json: { mode: 'owner' } }),
  );
  await page.route('**/api/v1/integrations/hyundai/vehicles', (route) =>
    confirmed
      ? route.fulfill({
          json: {
            vehicles: [{ id: 'my-car', name: '동의한 차량', model: '코나', powertrain: 'ICE' }],
          },
        })
      : route.fulfill({
          status: 409,
          json: { error: { code: 'hyundai_consent_required', message: '동의 필요' } },
        }),
  );
  await page.route('**/api/v1/integrations/hyundai/authorize', (route) =>
    route.fulfill({ json: { authorization_url: consentUrl } }),
  );
  await page.route('**/api/v1/integrations/hyundai/confirm', (route) => {
    expect(route.request().method()).toBe('POST');
    confirmed = route.request().postDataJSON().code === '01234567';
    return confirmed
      ? route.fulfill({ status: 204 })
      : route.fulfill({
          status: 422,
          json: { error: { code: 'hyundai_invalid_confirmation', message: '확인 코드 오류' } },
        });
  });
  await enterAccount(page, 'login');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await page.getByRole('button', { name: '현대 계정 연동', exact: true }).click();
  await expect(page.getByRole('button', { name: '동의한 차량 가져와 등록' })).toHaveCount(0);
  await page.getByRole('button', { name: '현대 계정 연결 시작' }).click();
  const [consent] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('button', { name: '현대 계정 로그인·동의' }).click(),
  ]);
  await consent.getByRole('button', { name: 'Test consent' }).click();
  const code = await consent.getByRole('button', { name: '01234567' }).innerText();
  await consent.close();
  const field = page.getByRole('textbox', { name: '현대 연결 확인 코드' });
  await field.fill('11111111');
  await page.getByRole('button', { name: '코드 확인하고 차량 불러오기' }).click();
  await expect(page.getByText(/확인 코드를 다시 확인해 주세요/)).toBeVisible();
  await expect(page.getByRole('button', { name: '동의한 차량 가져와 등록' })).toHaveCount(0);
  await field.fill(code);
  await page.getByRole('button', { name: '코드 확인하고 차량 불러오기' }).click();
  await expect(page.getByRole('button', { name: '동의한 차량 가져와 등록' })).toBeVisible();
  await expect(page.getByRole('button', { name: '현대 API로 차량 정보 불러오기' })).toHaveCount(0);
});

test('returning account login reaches registration but a reload cannot silently save as a signed-out account', async ({
  page,
  baseURL,
}) => {
  const { accounts, vehicles } = await mockService(page, baseURL!);
  await enterAccount(page, 'login');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(page).toHaveURL(/\/vehicle\?onboarding=1$/);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '등록하고 시작하기', exact: true })).toHaveCount(0);
  expect(accounts).toEqual(['/api/v1/auth/login']);
  expect(vehicles).toEqual([]);
  await page.goto(origin + '/garage');
  await expect(page.getByRole('button', { name: 'Google로 계속하기', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '내 차', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('start-demo')).toHaveCount(0);
  await page.getByRole('button', { name: '이메일로 로그인', exact: true }).click();
  await expect(page.getByRole('heading', { name: '로그인', exact: true })).toBeVisible();
});

test('signed-out local experience keeps device management behind explicit choices and reset still needs confirmation', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '예시 차량으로 둘러보기', exact: true }).click();
  await page.getByRole('button', { name: '로그인 및 설정', exact: true }).click();
  await expect(page.getByRole('heading', { name: '로그인', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^데이터 관리(?:\s|$)/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '기기 데이터 초기화', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: '기기 설정 보기', exact: true }).click();
  await page.getByRole('button', { name: /^출발·알림 설정(?:\s|$)/ }).click();
  await page.getByRole('textbox', { name: '여유 시간 (분)', exact: true }).fill('15');
  await page.getByRole('button', { name: '기본 시간 저장', exact: true }).click();
  await expect(page.getByText('저장 완료', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^데이터 관리(?:\s|$)/ }).click();
  await page.getByRole('button', { name: '기기 데이터 초기화', exact: true }).click();
  await expect(page.getByText('모든 로컬 데이터를 삭제할까요?', { exact: true })).toBeVisible();
  expect(
    (await page.evaluate(() => JSON.parse(localStorage.getItem('@drivemate/state:v1')!))).vehicles,
  ).toHaveLength(3);
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await expect(page.getByRole('button', { name: '모든 데이터 삭제', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '기기 데이터 초기화', exact: true }).click();
  await page.getByRole('button', { name: '모든 데이터 삭제', exact: true }).click();
  await expect(page.getByRole('button', { name: '계정 만들기', exact: true })).toBeVisible();
});
