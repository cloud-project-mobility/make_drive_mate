import assert from 'node:assert/strict';
import test from 'node:test';
import { BackendClient, type BackendSession } from '../services/backend';
import { SessionPersistence, type SessionStorage } from '../services/sessionPersistence';

const url = 'https://session.example.test';
const session: BackendSession = {
  access_token: 's'.repeat(43),
  token_type: 'bearer',
  expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
  user: { id: 'user-a', email: 'a@example.test', auth_provider: 'google', google_sub: 'subject-a' },
};
function memory() {
  let value: string | null = null;
  const storage: SessionStorage = {
    read: async () => value,
    write: async (next) => {
      value = next;
    },
  };
  return storage;
}
function response(body: unknown = session, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

test('native cold start restores only after server verification and stores no profile or Google tokens', async (t) => {
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    calls.push(init);
    return response();
  });
  const storage = memory();
  await new SessionPersistence('native', storage, () => true).remember(
    new BackendClient(url, session.access_token),
    session,
    () => true,
  );
  const saved = JSON.parse((await storage.read())!);
  assert.deepEqual(Object.keys(saved).sort(), ['token', 'url', 'version']);
  const restored = await new SessionPersistence('native', storage, () => true).restore(
    url,
    () => true,
  );
  assert.equal(restored?.user.id, session.user.id);
  assert.equal(
    (calls[1].headers as Record<string, string>).Authorization,
    `Bearer ${session.access_token}`,
  );
  assert.equal(calls[1].credentials, 'omit');
});
test('offline restore keeps credential for retry; a verified unauthorized response clears it', async (t) => {
  const storage = memory();
  await storage.write(JSON.stringify({ version: 1, url, token: session.access_token }));
  let offline = true;
  t.mock.method(globalThis, 'fetch', async () => {
    if (offline) throw new TypeError('offline');
    return response({ error: { code: 'unauthorized' } }, 401);
  });
  const saved = new SessionPersistence('native', storage, () => true);
  await assert.rejects(saved.restore(url, () => true));
  assert.match((await storage.read())!, /token/);
  offline = false;
  assert.equal(await saved.restore(url, () => true), null);
  assert.equal(await storage.read(), 'signed-out');
});
test('another server cannot receive saved credentials; malformed storage cannot authenticate', async (t) => {
  const fetcher = t.mock.method(globalThis, 'fetch', async () => response());
  const storage = memory();
  const saved = new SessionPersistence('native', storage, () => true);
  await storage.write(JSON.stringify({ version: 1, url, token: session.access_token }));
  assert.equal(await saved.restore('https://another.example.test', () => true), null);
  await storage.write('{broken');
  assert.equal(await saved.restore(url, () => true), null);
  assert.equal(fetcher.mock.callCount(), 0);
});
test('logout ordered behind an in-flight remember prevents cold-start resurrection', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, 'fetch', async () => {
    await gate;
    return response();
  });
  const storage = memory();
  const saved = new SessionPersistence('native', storage, () => true);
  let current = true;
  const login = saved.remember(
    new BackendClient(url, session.access_token),
    session,
    () => current,
  );
  await new Promise((resolve) => setImmediate(resolve));
  current = false;
  const logout = saved.forget();
  release();
  await Promise.all([login, logout]);
  assert.equal(await storage.read(), 'signed-out');
  assert.equal(await saved.restore(url, () => true), null);
});
test('a superseded restore cannot accept the late response of another account', async (t) => {
  let current = true;
  t.mock.method(globalThis, 'fetch', async () => {
    current = false;
    return response();
  });
  const storage = memory();
  await storage.write(JSON.stringify({ version: 1, url, token: session.access_token }));
  assert.equal(
    await new SessionPersistence('native', storage, () => true).restore(url, () => current),
    null,
  );
});
test('web persistence uses cookies and a non-secret logout marker, never localStorage bearer tokens', async (t) => {
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    calls.push(init);
    return response();
  });
  const storage = memory();
  const saved = new SessionPersistence('web', storage, (server) => server === url);
  await saved.remember(new BackendClient(url, session.access_token), session, () => true);
  assert.equal(await storage.read(), 'remembered');
  await saved.restore(url, () => true);
  assert.equal(calls[1].credentials, 'same-origin');
  assert.equal((calls[1].headers as Record<string, string>).Authorization, undefined);
  await saved.forget();
  assert.equal(await saved.restore(url, () => true), null);
  assert.equal(calls.length, 2);
});
test('unexpected session identity or expired server response is never persisted', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    response({ ...session, user: { ...session.user, id: 'other' } }),
  );
  const storage = memory();
  const saved = new SessionPersistence('native', storage, () => true);
  await assert.rejects(
    saved.remember(new BackendClient(url, session.access_token), session, () => true),
  );
  assert.equal(await storage.read(), null);
});
