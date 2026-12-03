import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';
import {
  BackendClient,
  BackendError,
  normalizeBackendUrl,
  type BackendSession,
} from '../services/backend';
import * as googleLogin from '../services/googleLogin';
import * as hyundaiMock from '../services/hyundaiMock';
import { createInitialState } from './state';
import { applyStateTransaction } from './stateTransaction';
import type { AppAction, AppState } from './types';

type Scope = ReturnType<typeof import('../state/BackendProvider').useBackend>;
type RequestHandler = (url: string, options?: RequestInit) => Promise<Response>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function session(id: string): BackendSession {
  return {
    access_token: `synthetic-session-${id}`,
    token_type: 'bearer',
    user: { id, email: `${id}@example.test` },
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  };
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

/** Run the real provider body with committed hook slots and controlled I/O, without React Native. */
function providerHarness(
  handle: RequestHandler,
  write: () => Promise<void> = async () => undefined,
  surface: { platform: string; origin?: string; development?: boolean } = { platform: 'ios' },
  initialAppState: AppState = createInitialState(),
) {
  interface Slot {
    value?: unknown;
    deps?: readonly unknown[];
    cleanup?: () => void;
  }
  const slots: Slot[] = [];
  const effects: (() => void)[] = [];
  const timers: { run: () => void; delay: number }[] = [];
  let cursor = 0;
  let scope!: Scope;
  let appState = initialAppState;
  const changed = (before: readonly unknown[] | undefined, after: readonly unknown[]) =>
    !before ||
    before.length !== after.length ||
    after.some((value, i) => !Object.is(value, before[i]));
  const hooks = {
    createContext: () => ({ Provider: Symbol('provider') }),
    createElement: (_type: unknown, props: { value: Scope }) => props.value,
    useContext: () => scope,
    useState<T>(initial: T | (() => T)) {
      const index = cursor++;
      if (!slots[index])
        slots[index] = { value: typeof initial === 'function' ? (initial as () => T)() : initial };
      const set = (next: T | ((previous: T) => T)) => {
        slots[index].value =
          typeof next === 'function' ? (next as (previous: T) => T)(slots[index].value as T) : next;
      };
      return [slots[index].value as T, set];
    },
    useRef<T>(initial: T) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: { current: initial } };
      return slots[index].value as { current: T };
    },
    useMemo<T>(compute: () => T, deps: readonly unknown[]) {
      const index = cursor++;
      if (!slots[index] || changed(slots[index].deps, deps))
        slots[index] = { value: compute(), deps };
      return slots[index].value as T;
    },
    useCallback<T>(callback: T, deps: readonly unknown[]) {
      return hooks.useMemo(() => callback, deps);
    },
    useEffect(effect: () => (() => void) | void, deps: readonly unknown[]) {
      const index = cursor++;
      const slot = slots[index] ?? (slots[index] = {});
      if (changed(slot.deps, deps)) {
        slot.deps = deps;
        effects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect() || undefined;
        });
      }
    },
    useLayoutEffect(effect: () => (() => void) | void, deps: readonly unknown[]) {
      hooks.useEffect(effect, deps);
    },
  };
  class ControlledClient extends BackendClient {
    constructor(url: string, token?: string, fetcher?: typeof fetch, onUnauthorized?: () => void) {
      super(
        url,
        token,
        fetcher ?? ((input, options) => handle(String(input), options)),
        onUnauthorized,
      );
    }
  }
  const source = readFileSync(
    fileURLToPath(new URL('../state/BackendProvider.tsx', import.meta.url)),
    'utf8',
  );
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  }).outputText;
  const module = { exports: {} as { BackendProvider: (props: { children: null }) => Scope } };
  const requireModule = (name: string) => {
    if (name === 'react') return { __esModule: true, default: hooks, ...hooks };
    if (name === './AppProvider')
      return {
        useApp: () => ({
          selectAccountGarage: async () => undefined,
          getCurrentState: () => appState,
          dispatch: (action: AppAction) => {
            try {
              appState = applyStateTransaction(appState, action).state;
              return { ok: true };
            } catch (error) {
              return { ok: false, error: error instanceof Error ? error.message : 'invalid' };
            }
          },
        }),
      };
    if (name === 'react-native')
      return {
        Platform: { OS: surface.platform },
        AppState: { currentState: 'active' },
        Linking: { addEventListener: () => ({ remove: () => undefined }) },
      };
    if (name === '@react-native-async-storage/async-storage')
      return { __esModule: true, default: { getItem: async () => null, setItem: write } };
    if (name === '../services/backend')
      return { BackendClient: ControlledClient, BackendError, normalizeBackendUrl };
    if (name === '../services/notifications')
      return { logoutWebReminders: async () => {}, resumeWebPushSession: async () => null };
    if (name === '../services/googleLogin') return googleLogin;
    if (name === '../services/savedSession')
      return {
        savedSession: {
          available: () => false,
          forget: async () => {},
          restore: async () => null,
          remember: async (_client: BackendClient, value: BackendSession) => value,
        },
      };
    if (name === '../services/hyundaiMock') return hyundaiMock;
    throw new Error(`Unexpected provider dependency: ${name}`);
  };
  new Function(
    'require',
    'module',
    'exports',
    'setTimeout',
    'clearTimeout',
    'window',
    '__DEV__',
    output,
  )(
    requireModule,
    module,
    module.exports,
    (run: () => void, delay: number) => {
      timers.push({ run, delay });
      return timers.length;
    },
    () => undefined,
    surface.origin ? { location: new URL(surface.origin) } : undefined,
    surface.development ?? true,
  );
  function render() {
    cursor = 0;
    scope = module.exports.BackendProvider({ children: null });
    while (effects.length) effects.shift()!();
    return scope;
  }
  return { render, timers, appState: () => appState };
}

test('HTTPS web uses its own API origin while local web and native retain the development default', () => {
  for (const [platform, origin, expected] of [
    ['web', 'https://drivemate.example.test', 'https://drivemate.example.test'],
    ['web', 'http://127.0.0.1:8081', 'http://127.0.0.1:18085'],
    ['ios', undefined, 'http://127.0.0.1:18085'],
  ] as const) {
    const harness = providerHarness(async () => json({}), undefined, { platform, origin });
    assert.equal(harness.render().url, expected);
  }
});

function googleStartFixture() {
  return {
    authorization_url:
      'https://accounts.google.com/o/oauth2/v2/auth?' +
      new URLSearchParams({
        response_type: 'code',
        code_challenge_method: 'S256',
        state: 's'.repeat(43),
        nonce: 'n'.repeat(43),
      }),
    login_ticket: 't'.repeat(43),
    expires_in: 600,
  };
}
function googleCompleteFixture() {
  return {
    status: 'complete',
    session: {
      ...session('google-account'),
      access_token: 'g'.repeat(43),
      user: {
        id: 'google-account',
        email: 'google@example.test',
        auth_provider: 'google',
        google_sub: 'verified-subject',
        name: 'Google 사용자',
      },
    },
    google_calendar: { connected: true },
  };
}

test('Google success authenticates without fetching or importing any vehicle', async () => {
  const calls: string[] = [];
  const harness = providerHarness(
    async (url) => {
      calls.push(url);
      if (url.endsWith('/auth/google/start')) return json(googleStartFixture());
      if (url.endsWith('/auth/google/complete')) return json(googleCompleteFixture());
      throw new Error('Unexpected test request');
    },
    undefined,
    { platform: 'web', origin: 'https://app.example.test' },
  );
  const result = await harness.render().authenticateGoogle(() => undefined);
  assert.deepEqual(result, { calendarConnected: true, mockVehicleImported: false });
  assert.equal(harness.appState().onboarded, true);
  assert.deepEqual(harness.appState().vehicles, []);
  assert.deepEqual(
    calls.map((url) => new URL(url).pathname),
    ['/api/v1/auth/google/start', '/api/v1/auth/google/complete'],
  );
  assert.equal(harness.render().session?.user.auth_provider, 'google');
});

test('Google authentication preserves an existing account vehicle and its edited name', async () => {
  const onboarded = applyStateTransaction(createInitialState(), {
    type: 'COMPLETE_ONBOARDING',
    demo: false,
  }).state;
  const garage = applyStateTransaction(onboarded, {
    type: 'ADD_VEHICLE',
    vehicle: {
      id: 'existing-vehicle',
      name: '내가 정한 이름',
      model: '현대 아반떼 · 2016',
      powertrain: 'ICE',
      odometerKm: 100123,
      createdAt: '2026-12-02T00:00:00Z',
    },
  }).state;
  const harness = providerHarness(
    async (url) => {
      if (url.endsWith('/auth/google/start')) return json(googleStartFixture());
      if (url.endsWith('/auth/google/complete')) return json(googleCompleteFixture());
      throw new Error('Google authentication must not access vehicle endpoints');
    },
    undefined,
    { platform: 'web', origin: 'https://app.example.test' },
    garage,
  );
  await harness.render().authenticateGoogle(() => undefined);
  assert.deepEqual(harness.appState(), garage);
});

test('a cancelled Google completion revokes its late session without changing the garage', async () => {
  const complete = deferred<Response>(),
    started = deferred<void>();
  const revoked: string[] = [];
  const harness = providerHarness(
    async (url, options) => {
      if (url.endsWith('/auth/google/start')) return json(googleStartFixture());
      if (url.endsWith('/auth/google/complete')) {
        started.resolve();
        return complete.promise;
      }
      if (url.endsWith('/auth/logout')) {
        revoked.push(new Headers(options?.headers).get('Authorization') ?? '');
        return json({ ok: true });
      }
      throw new Error('Cancelled login must not import vehicles');
    },
    undefined,
    { platform: 'web', origin: 'https://app.example.test' },
  );
  const controller = new AbortController();
  const pending = harness.render().authenticateGoogle(() => undefined, controller.signal);
  await started.promise;
  controller.abort();
  complete.resolve(json(googleCompleteFixture()));
  await assert.rejects(
    pending,
    (error: unknown) => error instanceof BackendError && error.code === 'google_login_cancelled',
  );
  assert.deepEqual(revoked, ['Bearer ' + 'g'.repeat(43)]);
  assert.equal(harness.render().session, null);
  assert.equal(harness.appState().onboarded, false);
  assert.equal(harness.appState().vehicles.length, 0);
});

test('Android release uses its deployed HTTPS service and prevents local server changes', async () => {
  const harness = providerHarness(async () => json({}), undefined, {
    platform: 'android',
    development: false,
  });
  const scope = harness.render();
  assert.equal(scope.url, 'https://d3p5p0ti3es5d7.cloudfront.net');
  assert.equal(scope.editableServer, false);
  await assert.rejects(scope.configure('http://127.0.0.1:18085'), /자동으로 연결/);
});

test('logout hides the current account immediately and its late response cannot clear a newer login', async () => {
  const logoutReply = deferred<Response>();
  let account = 'first';
  const harness = providerHarness(async (url) =>
    url.endsWith('/auth/logout') ? logoutReply.promise : json(session(account)),
  );
  let scope = harness.render();
  await scope.authenticate('login', 'first@example.test', 'synthetic-test-password');
  scope = harness.render();
  const firstClient = scope.client;
  assert.equal(scope.isCurrentClient(firstClient), true);
  const logout = scope.logout();
  assert.equal(scope.isCurrentClient(firstClient), false);
  scope = harness.render();
  assert.equal(scope.session, null);
  account = 'second';
  await scope.authenticate('login', 'second@example.test', 'synthetic-test-password');
  scope = harness.render();
  assert.equal(scope.session?.user.id, 'second');
  logoutReply.resolve(json({ ok: true }));
  await logout;
  scope = harness.render();
  assert.equal(scope.session?.user.id, 'second');
  assert.equal(scope.isCurrentClient(scope.client), true);
});

test('authentication cannot start while a different server address is being persisted', async () => {
  const write = deferred<void>();
  const requestedUrls: string[] = [];
  const harness = providerHarness(
    async (url) => {
      requestedUrls.push(url);
      return json(session('new-server'));
    },
    () => write.promise,
  );
  let scope = harness.render();
  const configuring = scope.configure('http://127.0.0.1:18088');
  await assert.rejects(
    scope.authenticate('login', 'new@example.test', 'synthetic-test-password'),
    /서버 주소를 저장하는 중/,
  );
  assert.deepEqual(requestedUrls, []);
  write.resolve();
  await configuring;
  scope = harness.render();
  assert.equal(scope.url, 'http://127.0.0.1:18088');
  await scope.authenticate('login', 'new@example.test', 'synthetic-test-password');
  assert.deepEqual(requestedUrls, ['http://127.0.0.1:18088/api/v1/auth/login']);
});

test('a login superseded by a server change discards and revokes its late token at the original server', async () => {
  const authReply = deferred<Response>();
  const requests: { url: string; bearer: string | null }[] = [];
  const harness = providerHarness(async (url, options) => {
    requests.push({ url, bearer: new Headers(options?.headers).get('Authorization') });
    return url.endsWith('/auth/login') ? authReply.promise : json({ ok: true });
  });
  let scope = harness.render();
  const originalUrl = scope.url;
  const authentication = scope.authenticate('login', 'old@example.test', 'synthetic-test-password');
  const rejected = assert.rejects(authentication, /서버 설정이 변경/);
  await scope.configure('http://127.0.0.1:18088');
  authReply.resolve(json(session('old-server')));
  await rejected;
  await new Promise<void>((done) => setImmediate(done));
  scope = harness.render();
  assert.equal(scope.session, null);
  assert.equal(scope.url, 'http://127.0.0.1:18088');
  assert.deepEqual(requests, [
    { url: `${originalUrl}/api/v1/auth/login`, bearer: null },
    { url: `${originalUrl}/api/v1/auth/logout`, bearer: 'Bearer synthetic-session-old-server' },
  ]);
});

test('old session timers and unauthorized responses cannot invalidate a newer account', async (t) => {
  let account = 'first';
  const harness = providerHarness(async (url) => {
    if (url.endsWith('/state'))
      return json({ error: { code: 'unauthorized', message: 'old session' } }, 401);
    if (url.endsWith('/auth/logout')) return json({ ok: true });
    return json(session(account));
  });
  let scope = harness.render();
  await scope.authenticate('login', 'first@example.test', 'synthetic-test-password');
  scope = harness.render();
  const firstClient = scope.client;
  const staleTimer = harness.timers.at(-1)!;
  await scope.logout();
  scope = harness.render();
  account = 'second';
  await scope.authenticate('login', 'second@example.test', 'synthetic-test-password');
  scope = harness.render();
  staleTimer.run();
  await assert.rejects(firstClient.snapshot(), /old session/);
  scope = harness.render();
  assert.equal(scope.session?.user.id, 'second');
  assert.equal(scope.isCurrentClient(scope.client), true);
  const expiredAt = Date.parse(scope.session!.expires_at) + 1;
  t.mock.method(Date, 'now', () => expiredAt);
  harness.timers.at(-1)!.run();
  assert.equal(scope.isCurrentClient(scope.client), false);
  assert.equal(harness.render().session, null);
});
