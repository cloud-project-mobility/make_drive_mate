import { useApp } from './AppProvider';
import { logoutWebReminders } from '../services/notifications';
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
import { savedSession } from '../services/savedSession';

export interface GoogleAuthenticationResult {
  calendarConnected: boolean;
  mockVehicleImported: boolean;
}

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
  session: BackendSession | null;
  sessionNotice: string;
  sessionRestoring: boolean;
  sessionRetryable: boolean;
  retrySession: () => Promise<void>;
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
  const [url, setUrl] = useState(initialServer);
  const [serverReady, setServerReady] = useState(!editableServer);
  const [sessionRestoring, setSessionRestoring] = useState(true);
  const [sessionRetryable, setSessionRetryable] = useState(false);
  const resuming = useRef(false);
  const [sessionData, setSessionData] = useState<{ value: BackendSession | null; notice: string }>({
    value: null,
    notice: '',
  });
  const session = sessionData.value;
  const sessionNotice = sessionData.notice;
  const generation = useRef(0);
  // These refs change synchronously, before React renders the next account/server scope.
  const sessionRef = useRef<BackendSession | null>(null);
  const rememberedToken = useRef<string | null>(null);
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
        if (!cancelled) setServerReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const retrySession = useCallback(async () => {
    if (!ready || !serverReady || resuming.current || configuring.current || googlePending.current)
      return;
    const version = generation.current;
    const original = sessionRef.current;
    const startedUrl = urlRef.current;
    if (original && rememberedToken.current !== original.access_token) return;
    const current = () => generation.current === version && urlRef.current === startedUrl;
    resuming.current = true;
    try {
      const previous = await savedSession.restore(startedUrl, current);
      if (!current()) return;
      if (!previous) {
        if (original && savedSession.available(startedUrl)) {
          generation.current += 1;
          sessionRef.current = null;
          setSessionData({
            value: null,
            notice: '로그인이 만료되거나 해제됐어요. 다시 로그인해 주세요.',
          });
        }
        setSessionRetryable(false);
        return;
      }
      if (
        original &&
        (original.user.id !== previous.user.id || original.access_token !== previous.access_token)
      ) {
        // A cookie changed in another browser tab. Never replace an active account implicitly.
        generation.current += 1;
        sessionRef.current = null;
        setSessionData({
          value: null,
          notice: '다른 탭에서 계정이 바뀌었어요. 로그인 계정을 다시 확인해 주세요.',
        });
        setSessionRetryable(false);
        return;
      }
      if (!original) await selectAccountGarage(startedUrl, previous.user.id, current);
      if (!current()) return;
      sessionRef.current = previous;
      rememberedToken.current = previous.access_token;
      setSessionData({ value: previous, notice: '' });
      setSessionRetryable(false);
    } catch {
      if (current()) {
        setSessionRetryable(true);
        setSessionData({
          value: original,
          notice: '저장된 로그인을 서버에서 확인하지 못했어요. 연결 후 다시 확인해 주세요.',
        });
      }
    } finally {
      resuming.current = false;
      setSessionRestoring(false);
    }
  }, [ready, serverReady, selectAccountGarage]);
  useEffect(() => {
    if (!ready || !serverReady) return;
    // The restore awaits storage/network before updating state; this is initial hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void retrySession();
    const subscription = NativeAppState.addEventListener('change', (state) => {
      if (state === 'active') void retrySession();
    });
    const receive = (event: MessageEvent) => {
      if (event.data?.type === 'drivemate-drive-action') void retrySession();
    };
    const online = () => {
      void retrySession();
    };
    if (Platform.OS === 'web') {
      navigator.serviceWorker?.addEventListener('message', receive);
      window.addEventListener('online', online);
    }
    return () => {
      subscription.remove();
      if (Platform.OS === 'web') {
        navigator.serviceWorker?.removeEventListener('message', receive);
        window.removeEventListener('online', online);
      }
    };
  }, [ready, serverReady, url, retrySession]);
  useEffect(() => {
    if (!session) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const persistent =
      rememberedToken.current === session.access_token && savedSession.available(url);
    const tick = async () => {
      if (!active || sessionRef.current?.access_token !== session.access_token) return;
      if (persistent) {
        await retrySession();
        if (active)
          timer = setTimeout(() => {
            void tick();
          }, 60_000);
      } else if (Date.parse(session.expires_at) <= Date.now()) {
        generation.current += 1;
        sessionRef.current = null;
        setSessionData({ value: null, notice: '서버 세션이 만료됐어요. 다시 로그인해 주세요.' });
      }
    };
    timer = setTimeout(
      () => {
        void tick();
      },
      Math.max(
        0,
        Math.min(
          Date.parse(session.expires_at) - Date.now() - (persistent ? 300_000 : 0),
          2_147_483_647,
        ),
      ),
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [session, url, retrySession]);
  const onUnauthorized = useCallback(() => {
    if (!session || sessionRef.current?.access_token !== session.access_token) return;
    generation.current += 1;
    void savedSession.forget().catch(() => {});
    sessionRef.current = null;
    setSessionData({
      value: null,
      notice: '서버 세션이 만료되거나 해제됐어요. 기기 기록은 유지돼요. 다시 로그인해 주세요.',
    });
  }, [session]);
  const client = useMemo(
    () => new BackendClient(url, session?.access_token),
    [url, session?.access_token],
  );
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
      await savedSession.forget();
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
      try {
        await selectAccountGarage(startedUrl, next.user.id, () => generation.current === current);
        if (generation.current !== current)
          throw new BackendError('서버 설정이 변경됐어요. 다시 로그인해 주세요.');
      } catch (error) {
        void new BackendClient(startedUrl, next.access_token).logout().catch(() => undefined);
        throw error;
      }
      sessionRef.current = next;
      setSessionData({ value: next, notice: '' });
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
          let remembered = false;
          try {
            issued = await savedSession.remember(
              new BackendClient(startedUrl, issued.access_token),
              issued,
              currentRequest,
            );
            remembered = savedSession.available(startedUrl);
          } catch {
            await savedSession.forget().catch(() => {});
            notice += ' 로그인 유지 설정에 실패했어요. 앱을 다시 열면 재로그인이 필요할 수 있어요.';
          }
          requireCurrent();
          // Commit the accepted session and onboarding synchronously before protected navigation
          // can unmount the sign-in button. Vehicle registration is always a separate user action.
          sessionRef.current = issued;
          rememberedToken.current = remembered ? issued.access_token : null;
          accepted = true;
          if (!getCurrentState().onboarded) {
            const onboarded = dispatch({ type: 'COMPLETE_ONBOARDING', demo: false });
            if (!onboarded.ok) notice += ' ' + onboarded.error;
          }
          setSessionData({ value: issued, notice });
          setSessionRetryable(false);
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
    setSessionRetryable(false);
    setSessionData({ value: null, notice });
    const forgetting = savedSession.forget();
    if (current) {
      const signedOutGeneration = generation.current;
      try {
        try {
          await forgetting;
        } finally {
          await logoutWebReminders(current.user.id).catch(() => {});
          await new BackendClient(urlRef.current, current.access_token).logout();
        }
      } catch (error) {
        if (signedOutGeneration === generation.current)
          setSessionData({
            value: null,
            notice: '기기에서는 로그아웃했지만 서버 세션 해제는 확인하지 못했어요.',
          });
        throw error;
      }
    } else await forgetting;
  }, []);
  return (
    <Context.Provider
      value={{
        url,
        editableServer,
        session,
        sessionNotice,
        sessionRestoring,
        sessionRetryable,
        retrySession,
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
