import assert from 'node:assert/strict';
import test from 'node:test';
import { BackendClient, BackendError } from '../services/backend';
import {
  completeGoogleLogin,
  googleReturnCode,
  parseGoogleLoginCompletion,
  parseGoogleLoginStart,
  startGoogleLogin,
  waitForGooglePoll,
} from '../services/googleLogin';

const secret = 'a'.repeat(43);
const authorization =
  'https://accounts.google.com/o/oauth2/v2/auth?' +
  new URLSearchParams({
    response_type: 'code',
    code_challenge_method: 'S256',
    state: secret,
    nonce: secret,
  }).toString();
function completion() {
  return {
    status: 'complete',
    session: {
      access_token: 's'.repeat(43),
      token_type: 'bearer',
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      user: {
        id: 'user-a',
        email: 'person@example.test',
        auth_provider: 'google',
        google_sub: 'google-subject',
        name: '사용자',
        picture: 'https://example.test/photo.png',
      },
    },
    google_calendar: { connected: true },
  };
}

test('Google login only opens an exact HTTPS Google PKCE authorization URL', () => {
  const valid = { authorization_url: authorization, login_ticket: secret, expires_in: 600 };
  assert.equal(parseGoogleLoginStart(valid).login_ticket, secret);
  for (const url of [
    authorization.replace('accounts.google.com', 'accounts.google.com.evil.test'),
    authorization.replace('https:', 'http:'),
    authorization + '#fragment',
    authorization.replace('S256', 'plain'),
  ]) {
    assert.throws(() => parseGoogleLoginStart({ ...valid, authorization_url: url }), BackendError);
  }
  assert.throws(() => parseGoogleLoginStart({ ...valid, expires_in: 900 }), BackendError);
});

test('session parser requires a verified Google session and preserves permission denial', () => {
  const value = completion();
  assert.equal(parseGoogleLoginCompletion(value).status, 'complete');
  assert.throws(
    () =>
      parseGoogleLoginCompletion({
        ...value,
        session: { ...value.session, user: { ...value.session.user, auth_provider: 'password' } },
      }),
    BackendError,
  );
  assert.throws(
    () =>
      parseGoogleLoginCompletion({
        ...value,
        session: { ...value.session, expires_at: '2000-01-01T00:00:00Z' },
      }),
    BackendError,
  );
  const deadline = new Date(Date.parse(value.session.expires_at) + 30 * 86400000).toISOString();
  const rolling = parseGoogleLoginCompletion({
    ...value,
    session: {
      ...value.session,
      access_token: 'a'.repeat(43) + '_' + Date.parse(deadline),
      absolute_expires_at: deadline,
    },
  });
  assert.equal(rolling.status === 'complete' && rolling.session.absolute_expires_at, deadline);
  const denied = parseGoogleLoginCompletion({ ...value, google_calendar: { connected: false } });
  assert.equal(denied.status === 'complete' && denied.google_calendar.connected, false);
  const unsafePicture = parseGoogleLoginCompletion({
    ...value,
    session: { ...value.session, user: { ...value.session.user, picture: 'javascript:alert(1)' } },
  });
  assert.equal(unsafePicture.status === 'complete' && unsafePicture.session.user.picture, null);
});

test('web Google calls include binding cookies while native proof and ordinary API calls stay separate', async () => {
  const calls: { input: string; init?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ input: String(input), init });
    return new Response(
      JSON.stringify(
        String(input).endsWith('/start')
          ? { authorization_url: authorization, login_ticket: secret, expires_in: 600 }
          : { status: 'pending' },
      ),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  const client = new BackendClient('http://localhost:18085', undefined, fetcher);
  const signal = new AbortController().signal;
  await startGoogleLogin(client, 'web', false, signal);
  await completeGoogleLogin(client, secret, 'web', null, signal);
  await completeGoogleLogin(client, secret, 'native', 'b'.repeat(43), signal);
  await client.request('/health');
  assert.deepEqual(
    calls.map((call) => call.init?.credentials),
    ['include', 'include', 'omit', 'omit'],
  );
  assert.deepEqual(JSON.parse(String(calls[2].init?.body)), {
    login_ticket: secret,
    return_code: 'b'.repeat(43),
  });
  assert.ok(calls.every((call) => !call.input.includes(secret)));
});

test('native return parser rejects alternate origins, duplicate proofs and provider tokens', () => {
  assert.equal(googleReturnCode('drivemate://google-return?code=' + secret), secret);
  for (const url of [
    'https://google-return?code=' + secret,
    'drivemate://evil?code=' + secret,
    'drivemate://google-return/path?code=' + secret,
    'drivemate://google-return?code=' + secret + '&code=' + secret,
    'drivemate://google-return?code=' + secret + '&access_token=private',
    'drivemate://google-return?code=short',
  ]) {
    assert.equal(googleReturnCode(url), null);
  }
});

test('cancelled polling stops immediately and does not leave a timer', async () => {
  const controller = new AbortController();
  const waiting = waitForGooglePoll(controller.signal);
  controller.abort();
  await assert.rejects(
    waiting,
    (error: unknown) => error instanceof BackendError && error.code === 'google_login_cancelled',
  );
  await assert.rejects(waitForGooglePoll(controller.signal), BackendError);
});
