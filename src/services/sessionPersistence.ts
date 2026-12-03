import { BackendClient, BackendError, type BackendSession } from './backend';
import { parseGoogleLoginCompletion } from './googleLogin';

export interface SessionStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

function parse(value: unknown): BackendSession {
  const result = parseGoogleLoginCompletion({
    status: 'complete',
    session: value,
    google_calendar: { connected: false },
  });
  if (result.status !== 'complete') throw new BackendError('로그인을 확인하지 못했어요.');
  return result.session;
}

// Serialize writes with logout and re-login, including the network response that precedes
// the write. A cancelled operation cannot overwrite a later account's credential.
export class SessionPersistence {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    private platform: 'web' | 'native',
    private storage: SessionStorage,
    readonly available: (url: string) => boolean,
  ) {}
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => {});
    return next;
  }
  forget() {
    // The web marker contains no secret. It blocks stale cookies even if logout is offline.
    return this.serial(() => this.storage.write('signed-out'));
  }
  remember(client: BackendClient, session: BackendSession, current: () => boolean) {
    if (!this.available(client.url)) return Promise.resolve(session);
    return this.serial(async () => {
      if (!current()) return session;
      const next = parse(
        await client.request('/auth/session/remember', {
          method: 'POST',
          body: { platform: this.platform },
          credentials: this.platform === 'web' ? 'same-origin' : 'omit',
        }),
      );
      if (next.access_token !== session.access_token || next.user.id !== session.user.id)
        throw new BackendError('저장할 로그인 계정이 일치하지 않아요.');
      if (!current()) return session;
      await this.storage.write(
        this.platform === 'native'
          ? JSON.stringify({ version: 1, url: client.url, token: next.access_token })
          : 'remembered',
      );
      if (!current()) await this.storage.write('signed-out');
      return next;
    });
  }
  restore(url: string, current: () => boolean) {
    if (!this.available(url)) return Promise.resolve(null);
    return this.serial(async () => {
      const saved = await this.storage.read();
      if (saved === 'signed-out' || !current()) return null;
      let token: string | undefined;
      if (this.platform === 'native') {
        if (!saved) return null;
        let record;
        try {
          record = JSON.parse(saved);
        } catch {
          await this.storage.write('signed-out');
          return null;
        }
        if (
          record?.version !== 1 ||
          typeof record.token !== 'string' ||
          !/^[A-Za-z0-9_-]{43}$/.test(record.token)
        ) {
          await this.storage.write('signed-out');
          return null;
        }
        if (record.url !== url) return null;
        token = record.token;
      }
      try {
        const next = parse(
          await new BackendClient(url, token).request('/auth/session/resume', {
            method: 'POST',
            body: {},
            credentials: this.platform === 'web' ? 'same-origin' : 'omit',
          }),
        );
        if (token && token !== next.access_token)
          throw new BackendError('저장된 로그인과 응답이 일치하지 않아요.');
        return current() ? next : null;
      } catch (error) {
        if (
          error instanceof BackendError &&
          error.status === 401 &&
          error.code === 'unauthorized'
        ) {
          if (current()) await this.storage.write('signed-out');
          return null;
        }
        // Offline, timeout and server failures are retryable; retain the OS-protected token.
        throw error;
      }
    });
  }
}
