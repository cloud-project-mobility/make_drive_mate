import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { BackendError, type BackendSession } from '../services/backend';

const url = 'https://drive.example.test';
const account = (id: string): BackendSession => ({
  user: { id, email: id + '@example.test' },
  access_token: id.padEnd(43, '_'),
  token_type: 'bearer',
  expires_at: new Date(Date.now() + 60000).toISOString(),
});

function nativeStorage(resolve: (token: string) => BackendSession) {
  let raw: string | null = null;
  const calls: string[] = [];
  const source = readFileSync(
    new URL('../services/sessionPersistence.ts', import.meta.url),
    'utf8',
  );
  const script = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {} as typeof import('../services/sessionPersistence');
  const imports: Record<string, unknown> = {
    'react-native': { Platform: { OS: 'ios' } },
    './backend': {
      BackendError,
      BackendClient: class {
        constructor(
          readonly origin: string,
          readonly token: string,
        ) {}
        async resumeSession() {
          calls.push(this.origin);
          return resolve(this.token);
        }
      },
    },
    './sessionStorage': {
      sessionStorage: {
        read: async () => raw,
        remove: async () => {
          raw = null;
        },
        write: async (value: string) => {
          raw = value;
        },
      },
    },
  };
  new Function('require', 'exports', script)((name: string) => imports[name], exports);
  return { ...exports, calls, raw: () => raw };
}

test('native recovery waits for the issuing server and retains the login across an offline start', async () => {
  const session = account('alice');
  let offline = true;
  const store = nativeStorage((token) => {
    assert.equal(token, session.access_token);
    if (offline) throw new BackendError('offline');
    return session;
  });
  await store.rememberSession(url, session, () => true);
  assert.equal(await store.restoreSession('https://elsewhere.example.test'), null);
  assert.deepEqual(store.calls, []);
  await assert.rejects(store.restoreSession(url), /offline/);
  offline = false;
  assert.deepEqual(await store.restoreSession(url), session);
  await store.forgetSession(url, session);
  assert.equal(store.raw(), null);
});

test('revocation, expiry, stale logout and account mismatches keep the correct garage closed', async () => {
  const first = account('first'),
    second = account('second');
  let revoked = false;
  const store = nativeStorage(() => {
    if (revoked) throw new BackendError('revoked', 401, 'unauthorized');
    return second;
  });
  await store.rememberSession(url, first, () => true);
  assert.equal(await store.restoreSession(url), null);
  assert.equal(store.raw(), null);
  await store.rememberSession(url, second, () => true);
  await store.forgetSession(url, first);
  assert.deepEqual(await store.restoreSession(url), second);
  revoked = true;
  assert.equal(await store.restoreSession(url), null);
  assert.equal(store.raw(), null);
  const calls = store.calls.length;
  await store.rememberSession(url, { ...first, expires_at: new Date(0).toISOString() }, () => true);
  assert.equal(await store.restoreSession(url), null);
  assert.equal(store.calls.length, calls);
});

test('a Google recovery credential survives its cached idle expiry until the issuing server checks it', async () => {
  const session = account('google');
  const cap = new Date(Date.now() + 30 * 86400000).toISOString();
  const store = nativeStorage(() => ({ ...session, absolute_expires_at: cap }));
  await store.rememberSession(
    url,
    { ...session, absolute_expires_at: cap, expires_at: new Date(0).toISOString() },
    () => true,
  );
  assert.equal(await store.restoreSession(url, account('other').access_token), null);
  assert.equal(
    (await store.restoreSession(url, session.access_token))?.access_token,
    session.access_token,
  );
  assert.equal(store.calls.length, 1);
});
