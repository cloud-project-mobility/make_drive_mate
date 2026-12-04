import { rememberSession, forgetSession, restoreSession } from '../services/sessionPersistence';
import { useApp } from './AppProvider';
import { logoutWebReminders, resumeWebPushSession } from '../services/notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState as NativeAppState, Linking, Platform } from 'react-native';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BackendClient,
  BackendError,
  normalizeBackendUrl,
  type BackendSession,
} from '../services/backend';
import {
  completeGoogleLogin,
  googleReturnCode,
  startGoogleLogin,
  waitForGooglePoll,
} from '../services/googleLogin';
import type { GoogleLoginCompletion } from '../services/googleLogin';

export interface GoogleAuthenticationResult {
  calendarConnected: boolean;
  mockVehicleImported: boolean;
}

const persistenceNotice = '이번 로그인은 앱을 닫으면 다시 필요할 수 있어요.';
const recoveryNotice = '저장된 로그인을 확인하지 못했어요. 연결 후 다시 시도해 주세요.';
const URL_KEY = '@drivemate/backend-url:v1';
const productionApi = 'https://d3p5p0ti3es5d7.cloudfront.net';
const localApi = 'http://127.0.0.1:18085';
const secureWeb =
  Platform.OS === 'web' && typeof window !== 'undefined' && window.location.protocol === 'https:';
const editableServer =
  process.env.EXPO_PUBLIC_ENABLE_SERVER_SETTINGS === 'true' ||
  (Platform.OS === 'web' ? !secureWeb : __DEV__);

function initialServer() {
  const fallback = secureWeb ? window.location.origin : editableServer ? localApi : productionApi;
  try {
    const configured = normalizeBackendUrl(process.env.EXPO_PUBLIC_API_BASE_URL || fallback);
    return !editableServer && !configured.startsWith('https://') ? fallback : configured;
  } catch {
    return fallback;
  }
}

interface BackendContextValue {
  url: string;
  editableServer: boolean;
  sessionReady: boolean;
  sessionRetryable: boolean;
  retrySession: () => void;
  session: BackendSession | null;
  sessionNotice: string;
  client: BackendClient;
  isCurrentClient: (client: BackendClient) => boolean;
  configure: (url: string) => Promise<void>;
  authenticate: (mode: 'register' | 'login', email: string, password: string) => Promise<void>;
  authenticateGoogle: (
    openAuthorization: (url: string) => Promise<void> | void,
    signal?: AbortSignal,
    link?: boolean,
  ) => Promise<GoogleAuthenticationResult>;
  googleSigningIn: boolean;
  googleLoginNotice: string;
  cancelGoogleLogin: () => void;
  logout: (notice?: string) => Promise<void>;
}
const Context = createContext<BackendContextValue | null>(null);
export function BackendProvider({ children }: { children: React.ReactNode }) {
  const { ready, selectAccountGarage, getCurrentState, dispatch } = useApp();
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [googleLoginNotice, setGoogleLoginNotice] = useState('');
  const googlePending = useRef<{ controller: AbortController; returnCode: string | null } | null>(
    null,
  );
  const [urlReady, setUrlReady] = useState(!editableServer);
  const [sessionReady, setSessionReady] = useState(false);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const retrySession = useCallback(() => setRecoveryAttempt((attempt) => attempt + 1), []);
  const [url, setUrl] = useState(initialServer);
  const [sessionData, setSessionData] = useState<{ value: BackendSession | null; notice: string }>({
    value: null,
    notice: '',
  });
  const session = sessionData.value;
  const sessionNotice = sessionData.notice;
  const generation = useRef(0);
  const expiringLogin = useRef<{ version: number; token: string } | null>(null);
  // These refs change synchronously, before React renders the next account/server scope.
  const sessionRef = useRef<BackendSession | null>(null);
  const urlRef = useRef(url);
  const configuring = useRef(false);
  useEffect(() => {
    if (Platform.OS === 'web') return () => googlePending.current?.controller.abort();
    const receive = ({ url }: { url: string }) => {
      const code = googleReturnCode(url);
      if (code && googlePending.current && !googlePending.current.controller.signal.aborted)
        googlePending.current.returnCode = code;
    };
    const subscription = Linking.addEventListener('url', receive);
    return () => {
      subscription.remove();
      googlePending.current?.controller.abort();
    };
  }, []);
  const cancelGoogleLogin = useCallback(() => googlePending.current?.controller.abort(), []);
  useEffect(() => {
    if (!editableServer) return;
    const started = generation.current;
    let cancelled = false;
    void AsyncStorage.getItem(URL_KEY)
      .then((saved) => {
        if (saved && !cancelled && generation.current === started) {
          const next = normalizeBackendUrl(saved);
          urlRef.current = next;
          setUrl(next);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setUrlReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!ready || !urlReady) return;
    const version = generation.current;
    let active = true;
    let busy = false;
    const current = () => active && version === generation.current && !sessionRef.current;
    async function resume() {
      if (!current() || busy) return;
      busy = true;
      try {
        const expected = expiringLogin.current;
        const previous = await restoreSession(
          url,
          expected?.version === version ? expected.token : undefined,
        );
        if (!current()) return;
        if (!previous) {
          setSessionData((data) =>
            data.notice === recoveryNotice ? { value: null, notice: '' } : data,
          );
          return;
        }
        await selectAccountGarage(url, previous.user.id, current);
        if (!current()) return;
        sessionRef.current = previous;
        setSessionData({ value: previous, notice: '' });
      } catch {
        if (current())
          setSessionData({
            value: null,
            notice: recoveryNotice,
          });
      } finally {
        busy = false;
        if (active) setSessionReady(true);
      }
    }
    void resume();
    const onActive = (state: string) => {
      if (state === 'active') void resume();
    };
    const sub = Platform.OS === 'web' ? null : NativeAppState.addEventListener('change', onActive);
    if (Platform.OS === 'web') window.addEventListener('online', resume);
    return () => {
      active = false;
      sub?.remove();
      if (Platform.OS === 'web') window.removeEventListener('online', resume);
    };
  }, [ready, urlReady, url, selectAccountGarage, recoveryAttempt]);
  useEffect(() => {
    if (!session) return;
    const remaining = Date.parse(session.expires_at) - Date.now();
    const timer = setTimeout(
      () => {
        if (sessionRef.current?.access_token !== session.access_token) return;
        generation.current += 1;
        // Server activity may have moved a Google idle deadline since the last response.
        // Close the garage while checking. Only a server-confirmed session can reopen it.
        const canResume =
          session.absolute_expires_at && Date.parse(session.absolute_expires_at) > Date.now();
        if (canResume) {
          expiringLogin.current = { version: generation.current, token: session.access_token };
          retrySession();
        } else void forgetSession(urlRef.current, session).catch(() => undefined);
        sessionRef.current = null;
        setSessionData({ value: null, notice: '서버 세션이 만료됐어요. 다시 로그인해 주세요.' });
      },
      Math.max(0, Math.min(remaining, 2_147_483_647)),
    );
    return () => clearTimeout(timer);
  }, [session, retrySession]);
  useEffect(() => {
    if (!ready || !sessionReady || Platform.OS !== 'web' || !secureWeb || sessionRef.current)
      return;
    const version = generation.current;
    let active = true;
    const current = () => active && generation.current === version && !sessionRef.current;
    const resume = async () => {
      const previous = await resumeWebPushSession(new BackendClient(url));
      if (!previous || !current()) return;
      await selectAccountGarage(url, previous.user.id, current);
      if (!current()) return;
      sessionRef.current = previous;
      setSessionData({ value: previous, notice: '' });
    };
    const receive = (event: MessageEvent) => {
      if (event.data?.type === 'drivemate-drive-action') void resume().catch(() => {});
    };
    void resume().catch(() => {});
    navigator.serviceWorker?.addEventListener('message', receive);
    return () => {
      active = false;
      navigator.serviceWorker?.removeEventListener('message', receive);
    };
  }, [ready, sessionReady, url, selectAccountGarage]);
  const onUnauthorized = useCallback(() => {
    if (!session || sessionRef.current?.access_token !== session.access_token) return;
    generation.current += 1;
    void forgetSession(urlRef.current, session).catch(() => undefined);
    sessionRef.current = null;
    setSessionData({
      value: null,
      notice: '서버 세션이 만료되거나 해제됐어요. 기기 기록은 유지돼요. 다시 로그인해 주세요.',
    });
  }, [session]);
  const client = useMemo(() => new BackendClient(url, session?.access_token), [url, session]);
  const clientScope = useRef({ client, token: session?.access_token });
  useLayoutEffect(() => {
    clientScope.current = { client, token: session?.access_token };
    client.setUnauthorizedHandler(onUnauthorized);
    return () => client.setUnauthorizedHandler(undefined);
  }, [client, session, onUnauthorized]);
  const isCurrentClient = useCallback(
    (candidate: BackendClient) =>
      !!sessionRef.current &&
      candidate === clientScope.current.client &&
      sessionRef.current.access_token === clientScope.current.token &&
      candidate.url === urlRef.current,
    [],
  );
  const configure = useCallback(async (input: string) => {
    if (!editableServer)
      throw new BackendError('이 앱은 배포된 DriveMate 서버에 자동으로 연결돼요.');
    if (sessionRef.current) throw new BackendError('로그아웃한 뒤 서버 주소를 변경해 주세요.');
    if (configuring.current)
      throw new BackendError('서버 주소를 저장하는 중이에요. 잠시 뒤 다시 시도해 주세요.');
    const next = normalizeBackendUrl(input);
    googlePending.current?.controller.abort();
    generation.current += 1;
    configuring.current = true;
    try {
      await AsyncStorage.setItem(URL_KEY, next);
      urlRef.current = next;
      setUrl(next);
    } finally {
      configuring.current = false;
    }
  }, []);
  const authenticate = useCallback(
    async (mode: 'register' | 'login', email: string, password: string) => {
      googlePending.current?.controller.abort();
      if (configuring.current)
        throw new BackendError('서버 주소를 저장하는 중이에요. 잠시 뒤 로그인해 주세요.');
      const current = ++generation.current;
      const startedUrl = urlRef.current;
      const next = await new BackendClient(startedUrl).authenticate(mode, email, password);
      if (
        !next.access_token ||
        !next.user?.id ||
        !next.user.email ||
        !Number.isFinite(Date.parse(next.expires_at)) ||
        Date.parse(next.expires_at) <= Date.now()
      )
        throw new BackendError('로그인 응답 형식을 확인할 수 없어요.');
      if (generation.current !== current) {
        // A superseded login must not leave its newly issued session active on the server.
        void new BackendClient(startedUrl, next.access_token).logout().catch(() => undefined);
        throw new BackendError('서버 설정이 변경됐어요. 다시 로그인해 주세요.');
      }
      let notice = '';
      try {
        const active = () => generation.current === current;
        await selectAccountGarage(startedUrl, next.user.id, active);
        await rememberSession(startedUrl, next, active).catch(() => {
          notice = persistenceNotice;
        });
        if (generation.current !== current)
          throw new BackendError('서버 설정이 변경됐어요. 다시 로그인해 주세요.');
      } catch (error) {
        void new BackendClient(startedUrl, next.access_token).logout().catch(() => undefined);
        throw error;
      }
      sessionRef.current = next;
      setSessionData({ value: next, notice });
    },
    [selectAccountGarage],
  );
  const authenticateGoogle = useCallback(
    async (
      openAuthorization: (url: string) => Promise<void> | void,
      signal?: AbortSignal,
      link = false,
    ): Promise<GoogleAuthenticationResult> => {
      if (configuring.current)
        throw new BackendError('서버 주소를 저장하는 중이에요. 잠시 뒤 로그인해 주세요.');
      if (link && !sessionRef.current)
        throw new BackendError('기존 DriveMate 계정으로 먼저 로그인해 주세요.');
      googlePending.current?.controller.abort();
      const controller = new AbortController();
      const pending = { controller, returnCode: null as string | null };
      const cancel = () => controller.abort();
      if (signal?.aborted) cancel();
      else signal?.addEventListener('abort', cancel, { once: true });
      googlePending.current = pending;
      setGoogleSigningIn(true);
      setGoogleLoginNotice('Google 계정을 선택하고 요청한 권한을 확인해 주세요.');
      const current = ++generation.current;
      const startedUrl = urlRef.current;
      const originalToken = sessionRef.current?.access_token;
      const currentRequest = () =>
        generation.current === current &&
        !controller.signal.aborted &&
        urlRef.current === startedUrl;
      const requireCurrent = () => {
        if (!currentRequest())
          throw new BackendError(
            'Google 로그인을 취소했거나 계정 설정이 바뀌었어요.',
            0,
            'google_login_cancelled',
          );
      };
      const platform = Platform.OS === 'web' ? 'web' : 'native';
      const requestClient = new BackendClient(startedUrl, link ? originalToken : undefined);
      let issued: BackendSession | null = null;
      let accepted = false;
      try {
        requireCurrent();
        const start = await startGoogleLogin(requestClient, platform, link, controller.signal);
        requireCurrent();
        await openAuthorization(start.authorization_url);
        const deadline = Date.now() + start.expires_in * 1000;
        let networkFailures = 0;
        while (Date.now() < deadline) {
          requireCurrent();
          // Keep the system browser flow alive while iOS/Android suspend the app.
          if (platform === 'native' && NativeAppState.currentState !== 'active') {
            await waitForGooglePoll(controller.signal);
            continue;
          }
          let result: GoogleLoginCompletion;
          try {
            result = await completeGoogleLogin(
              requestClient,
              start.login_ticket,
              platform,
              pending.returnCode,
              controller.signal,
            );
            networkFailures = 0;
          } catch (error) {
            requireCurrent();
            if (
              platform === 'native' &&
              error instanceof BackendError &&
              error.code === 'google_return_invalid'
            ) {
              // A stale return link from an earlier attempt cannot complete or cancel the current login.
              pending.returnCode = null;
              await waitForGooglePoll(controller.signal);
              continue;
            }
            if (
              error instanceof BackendError &&
              error.code === 'network_error' &&
              ++networkFailures <= 3
            ) {
              await waitForGooglePoll(controller.signal);
              continue;
            }
            throw error;
          }
          if (result.status === 'pending') {
            await waitForGooglePoll(controller.signal);
            continue;
          }
          issued = result.session;
          requireCurrent();
          await selectAccountGarage(startedUrl, issued.user.id, currentRequest);
          requireCurrent();
          let notice = result.google_calendar.connected
            ? 'Google 로그인과 캘린더 연결을 완료했어요.'
            : 'Google 로그인은 완료됐어요. 캘린더를 사용하려면 읽기 권한 연결을 완료해 주세요.';
          await rememberSession(startedUrl, issued, currentRequest).catch(() => {
            notice += ' ' + persistenceNotice;
          });
          requireCurrent();
          // Commit the accepted session and onboarding synchronously before protected navigation
          // can unmount the sign-in button. Vehicle registration is always a separate user action.
          sessionRef.current = issued;
          accepted = true;
          if (!getCurrentState().onboarded) {
            const onboarded = dispatch({ type: 'COMPLETE_ONBOARDING', demo: false });
            if (!onboarded.ok) notice += ' ' + onboarded.error;
          }
          setSessionData({ value: issued, notice });
          setGoogleLoginNotice(notice);
          if (originalToken && originalToken !== issued.access_token)
            void new BackendClient(startedUrl, originalToken).logout().catch(() => undefined);
          return {
            calendarConnected: result.google_calendar.connected,
            mockVehicleImported: false,
          };
        }
        throw new BackendError(
          'Google 로그인 시간이 지났어요. 다시 시작해 주세요.',
          409,
          'google_login_expired',
        );
      } catch (error) {
        const safe = controller.signal.aborted
          ? new BackendError('Google 로그인을 취소했어요.', 0, 'google_login_cancelled')
          : error;
        if (googlePending.current === pending)
          setGoogleLoginNotice(
            safe instanceof Error ? safe.message : 'Google 로그인에 실패했어요.',
          );
        throw safe;
      } finally {
        signal?.removeEventListener('abort', cancel);
        if (issued && !accepted)
          void new BackendClient(startedUrl, issued.access_token).logout().catch(() => undefined);
        if (googlePending.current === pending) {
          googlePending.current = null;
          setGoogleSigningIn(false);
        }
      }
    },
    [selectAccountGarage, dispatch, getCurrentState],
  );
  const logout = useCallback(async (notice = '') => {
    googlePending.current?.controller.abort();
    const current = sessionRef.current;
    generation.current += 1;
    sessionRef.current = null;
    setSessionData({ value: null, notice });
    if (current) {
      const signedOutGeneration = generation.current;
      try {
        const signedOutUrl = urlRef.current;
        await Promise.all([
          forgetSession(signedOutUrl, current),
          logoutWebReminders(current.user.id)
            .catch(() => {})
            .then(() => new BackendClient(signedOutUrl, current.access_token).logout()),
        ]);
      } catch (error) {
        if (signedOutGeneration === generation.current)
          setSessionData({
            value: null,
            notice: '기기에서는 로그아웃했지만 서버 세션 해제는 확인하지 못했어요.',
          });
        throw error;
      }
    }
  }, []);
  return (
    <Context.Provider
      value={{
        url,
        editableServer,
        sessionReady,
        sessionRetryable: !session && sessionNotice === recoveryNotice,
        retrySession,
        session,
        sessionNotice,
        client,
        isCurrentClient,
        configure,
        authenticate,
        authenticateGoogle,
        googleSigningIn,
        googleLoginNotice,
        cancelGoogleLogin,
        logout,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useBackend() {
  const value = useContext(Context);
  if (!value) throw new Error('useBackend must be used within BackendProvider');
  return value;
}
