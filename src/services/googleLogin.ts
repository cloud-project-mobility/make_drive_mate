import { BackendClient, BackendError, type BackendSession } from './backend';

export interface GoogleLoginStart {
  authorization_url: string;
  login_ticket: string;
  expires_in: number;
}
export type GoogleLoginCompletion =
  | { status: 'pending' }
  | { status: 'complete'; session: BackendSession; google_calendar: { connected: boolean } };

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function optionalText(value: unknown, max: number): value is string | null | undefined {
  return (
    value === null || value === undefined || (typeof value === 'string' && value.length <= max)
  );
}
function invalid(): BackendError {
  return new BackendError(
    'Google 로그인 응답을 확인할 수 없어요. 다시 시작해 주세요.',
    502,
    'invalid_response',
  );
}
export function parseGoogleLoginStart(value: unknown): GoogleLoginStart {
  if (
    !object(value) ||
    typeof value.authorization_url !== 'string' ||
    value.authorization_url.length > 6000 ||
    typeof value.login_ticket !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(value.login_ticket) ||
    typeof value.expires_in !== 'number' ||
    !Number.isInteger(value.expires_in) ||
    value.expires_in < 1 ||
    value.expires_in > 600
  )
    throw invalid();
  let url: URL;
  try {
    url = new URL(value.authorization_url);
  } catch {
    throw invalid();
  }
  if (
    url.origin !== 'https://accounts.google.com' ||
    url.pathname !== '/o/oauth2/v2/auth' ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.get('response_type') !== 'code' ||
    url.searchParams.get('code_challenge_method') !== 'S256' ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('state') ?? '') ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('nonce') ?? '')
  )
    throw invalid();
  return {
    authorization_url: url.href,
    login_ticket: value.login_ticket,
    expires_in: value.expires_in,
  };
}
export function parseGoogleLoginCompletion(value: unknown): GoogleLoginCompletion {
  if (!object(value)) throw invalid();
  if (value.status === 'pending') return { status: 'pending' };
  const session = value.session;
  if (
    value.status !== 'complete' ||
    !object(session) ||
    !object(session.user) ||
    !object(value.google_calendar) ||
    typeof value.google_calendar.connected !== 'boolean' ||
    typeof session.access_token !== 'string' ||
    !/^[A-Za-z0-9_-]{32,256}$/.test(session.access_token) ||
    session.token_type !== 'bearer' ||
    typeof session.expires_at !== 'string' ||
    !Number.isFinite(Date.parse(session.expires_at)) ||
    Date.parse(session.expires_at) <= Date.now() ||
    (session.absolute_expires_at !== undefined &&
      (typeof session.absolute_expires_at !== 'string' ||
        !Number.isFinite(Date.parse(session.absolute_expires_at)) ||
        Date.parse(session.absolute_expires_at) < Date.parse(session.expires_at)))
  )
    throw invalid();
  const user = session.user;
  if (
    typeof user.id !== 'string' ||
    !user.id ||
    user.id.length > 100 ||
    typeof user.email !== 'string' ||
    user.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email) ||
    user.auth_provider !== 'google' ||
    typeof user.google_sub !== 'string' ||
    !user.google_sub ||
    user.google_sub.length > 255 ||
    !optionalText(user.name, 200) ||
    !optionalText(user.given_name, 100) ||
    !optionalText(user.family_name, 100) ||
    !optionalText(user.picture, 2048)
  )
    throw invalid();
  let picture = user.picture;
  if (typeof picture === 'string') {
    try {
      const url = new URL(picture);
      if (url.protocol !== 'https:' || url.username || url.password) picture = null;
    } catch {
      picture = null;
    }
  }
  return {
    status: 'complete',
    session: {
      access_token: session.access_token,
      token_type: 'bearer',
      expires_at: session.expires_at,
      ...(session.absolute_expires_at ? { absolute_expires_at: session.absolute_expires_at } : {}),
      user: {
        id: user.id,
        email: user.email,
        auth_provider: 'google',
        google_sub: user.google_sub,
        name: user.name,
        given_name: user.given_name,
        family_name: user.family_name,
        picture,
      },
    },
    google_calendar: { connected: value.google_calendar.connected },
  };
}
export async function readGoogleLoginStatus(
  client: BackendClient,
  signal?: AbortSignal,
): Promise<boolean> {
  const result = await client.request<unknown>('/auth/google/status', { signal });
  if (!object(result) || typeof result.configured !== 'boolean') throw invalid();
  return result.configured;
}
export async function startGoogleLogin(
  client: BackendClient,
  platform: 'web' | 'native',
  link: boolean,
  signal: AbortSignal,
): Promise<GoogleLoginStart> {
  return parseGoogleLoginStart(
    await client.request<unknown>(link ? '/auth/google/link/start' : '/auth/google/start', {
      method: 'POST',
      body: { platform },
      signal,
      credentials: platform === 'web' ? 'include' : 'omit',
    }),
  );
}
export async function completeGoogleLogin(
  client: BackendClient,
  ticket: string,
  platform: 'web' | 'native',
  returnCode: string | null,
  signal: AbortSignal,
): Promise<GoogleLoginCompletion> {
  return parseGoogleLoginCompletion(
    await client.request<unknown>('/auth/google/complete', {
      method: 'POST',
      body: { login_ticket: ticket, ...(returnCode ? { return_code: returnCode } : {}) },
      signal,
      credentials: platform === 'web' ? 'include' : 'omit',
    }),
  );
}
export function googleReturnCode(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'drivemate:' ||
      url.hostname !== 'google-return' ||
      (url.pathname !== '' && url.pathname !== '/') ||
      url.username ||
      url.password ||
      url.hash ||
      Array.from(url.searchParams.keys()).some((key) => key !== 'code') ||
      url.searchParams.getAll('code').length !== 1
    )
      return null;
    const code = url.searchParams.get('code');
    return code && /^[A-Za-z0-9_-]{43}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}
export function waitForGooglePoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      reject(new BackendError('Google 로그인을 취소했어요.', 0, 'google_login_cancelled'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 1500);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}
