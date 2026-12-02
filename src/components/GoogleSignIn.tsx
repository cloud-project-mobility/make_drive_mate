import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Text, View } from 'react-native';
import { useBackend, type GoogleAuthenticationResult } from '../state/BackendProvider';
import { BackendError } from '../services/backend';
import { readGoogleLoginStatus } from '../services/googleLogin';
import { Button, Notice, shared } from './ui';

function closePopup(popup: Window | null) {
  try {
    if (popup && !popup.closed) popup.close();
  } catch {
    // Google may isolate the popup with COOP. Authentication still completes by our bound API.
  }
}

export default function GoogleSignIn({
  onAuthenticated,
  link = false,
  disabled = false,
  title,
  description,
  onDark = false,
}: {
  onAuthenticated?: (result: GoogleAuthenticationResult) => void;
  link?: boolean;
  disabled?: boolean;
  title?: string;
  description?: string;
  onDark?: boolean;
}) {
  const { client, authenticateGoogle, googleSigningIn, cancelGoogleLogin } = useBackend();
  const [availability, setAvailability] = useState<{
    client: typeof client;
    ready: boolean;
  } | null>(null);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const request = useRef<AbortController | null>(null);
  const popup = useRef<Window | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Native callback navigation keeps the provider's transaction alive until its one-time return proof arrives.
      if (Platform.OS === 'web') {
        request.current?.abort();
        closePopup(popup.current);
      }
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void readGoogleLoginStatus(client, controller.signal)
      .then((ready) => {
        if (!controller.signal.aborted) setAvailability({ client, ready });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAvailability({ client, ready: false });
      });
    return () => controller.abort();
  }, [client]);

  async function signIn() {
    if (disabled || googleSigningIn || availability?.client !== client || !availability.ready)
      return;
    setError('');
    if (Platform.OS === 'web') {
      // Open before the first await so browsers treat it as the user's button action.
      const opened = window.open('about:blank', '_blank', 'popup,width=520,height=700');
      if (!opened) {
        setError('Google 로그인 창을 열 수 없어요. 팝업을 허용한 뒤 다시 눌러 주세요.');
        return;
      }
      // Keep the browser's auxiliary-window relationship so the app can close this
      // strictly allowlisted Google flow; no credential is communicated through opener.
      popup.current = opened;
    }
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await authenticateGoogle(
        async (url) => {
          if (Platform.OS === 'web') {
            if (!popup.current || popup.current.closed)
              throw new BackendError('Google 로그인 창이 닫혔어요. 다시 시작해 주세요.');
            popup.current.location.replace(url);
          } else await Linking.openURL(url);
        },
        controller.signal,
        link,
      );
      onAuthenticated?.(result);
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : 'Google 로그인에 실패했어요.');
    } finally {
      closePopup(popup.current);
      popup.current = null;
      if (request.current === controller) request.current = null;
    }
  }
  const checking = availability?.client !== client;
  const unavailable = !checking && !availability.ready;
  return (
    <View style={shared.stack}>
      <Button
        variant={onDark ? 'white' : 'primary'}
        icon={onDark ? 'calendar' : undefined}
        title={title ?? (link ? 'Google 계정 연결' : 'Google로 시작하기')}
        onPress={() => {
          void signIn();
        }}
        loading={googleSigningIn}
        disabled={disabled || checking || unavailable || googleSigningIn}
        testID={link ? 'google-link' : 'google-sign-in'}
      />
      {description !== '' && (
        <Text style={shared.muted}>
          {description ??
            (link
              ? '현재 계정과 같은 이메일의 Google 계정을 선택해 주세요.'
              : 'Google 계정으로 로그인하고, 동의한 캘린더 일정을 불러와요.')}
        </Text>
      )}
      {unavailable ? (
        <Notice title="Google 로그인 설정을 확인하고 있어요. 잠시 후 다시 시도하거나 이메일로 로그인해 주세요." />
      ) : null}
      {googleSigningIn ? (
        <Button
          title="Google 로그인 취소"
          variant={onDark ? 'glass' : 'ghost'}
          onPress={cancelGoogleLogin}
        />
      ) : null}
      {error ? <Notice title={error} tone="error" /> : null}
    </View>
  );
}
