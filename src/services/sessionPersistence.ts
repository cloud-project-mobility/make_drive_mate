import { Platform } from 'react-native';
import { BackendClient, BackendError, type BackendSession } from './backend';
import { sessionStorage } from './sessionStorage';

interface SavedLogin {
  url: string;
  account: string;
  expires: string;
  credential: string;
}

// Keep logout and replacement logins ordered even when a native keychain write is pending.
let pending = Promise.resolve();
function ordered<T>(operation: () => Promise<T>) {
  const result = pending.then(operation);
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function recoverable(url: string) {
  const address = new URL(url);
  return (
    address.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname)
  );
}

async function read(): Promise<SavedLogin | null> {
  const raw = await sessionStorage.read();
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (
      typeof data?.url === 'string' &&
      typeof data.account === 'string' &&
      typeof data.credential === 'string' &&
      Date.parse(data.expires) > Date.now()
    )
      return data;
  } catch {
    /* Clear a damaged local record. */
  }
  await sessionStorage.remove();
  return null;
}

export function rememberSession(url: string, session: BackendSession, current: () => boolean) {
  return ordered(async () => {
    if (!current()) return;
    await sessionStorage.remove();
    if (!recoverable(url)) throw new Error('Secure session storage requires HTTPS or loopback.');
    const credential =
      Platform.OS === 'web'
        ? (await new BackendClient(url, session.access_token).bindBrowserSession()).proof
        : session.access_token;
    if (current())
      await sessionStorage.write(
        JSON.stringify({
          url,
          account: session.user.id,
          expires: session.absolute_expires_at ?? session.expires_at,
          credential,
        } satisfies SavedLogin),
      );
  });
}

function credentialFor(token: string) {
  return Platform.OS === 'web' ? token.slice(22) : token;
}

export function forgetSession(url: string, session: BackendSession) {
  return ordered(async () => {
    const saved = await read();
    const credential = credentialFor(session.access_token);
    if (saved?.url === url && saved.credential === credential) await sessionStorage.remove();
  });
}

export function restoreSession(url: string, expectedToken?: string) {
  return ordered(async () => {
    const saved = await read();
    if (!saved || saved.url !== url || !recoverable(url)) return null;
    if (expectedToken && saved.credential !== credentialFor(expectedToken)) return null;
    const browser = Platform.OS === 'web';
    try {
      const session = await new BackendClient(
        url,
        browser ? undefined : saved.credential,
      ).resumeSession(browser ? saved.credential : undefined);
      if (session.user.id === saved.account && Date.parse(session.expires_at) > Date.now())
        return session;
    } catch (error) {
      if (!(error instanceof BackendError) || error.status !== 401) throw error;
    }
    // A second browser tab can replace the record during the HTTP round trip.
    if ((await read())?.credential === saved.credential) await sessionStorage.remove();
    return null;
  });
}
