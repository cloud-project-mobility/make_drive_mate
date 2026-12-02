import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Card, Chip, Notice, SectionTitle, shared } from '../components/ui';
import GoogleSignIn from '../components/GoogleSignIn';
import { useBackend } from '../state/BackendProvider';
import { backendMessage, type IntegrationStatus } from '../services/backend';
import { useMounted } from '../services/useMounted';

export default function BackendIntegrations() {
  const { client, isCurrentClient } = useBackend();
  const isMounted = useMounted();
  const [response, setResponse] = useState<{
    client: typeof client;
    status: IntegrationStatus;
  } | null>(null);
  const status = response?.client === client ? response.status : null;
  const [disconnect, setDisconnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const refresh = useCallback(async () => {
    if (!isCurrentClient(client)) return;
    setBusy(true);
    setError('');
    try {
      const next = await client.integrations();
      if (isMounted() && isCurrentClient(client)) setResponse({ client, status: next });
    } catch (cause) {
      if (isMounted() && isCurrentClient(client)) setError(backendMessage(cause));
    } finally {
      if (isMounted() && isCurrentClient(client)) setBusy(false);
    }
  }, [client, isCurrentClient, isMounted]);
  useEffect(() => {
    let active = true;
    void client
      .integrations()
      .then((next) => {
        if (active && isCurrentClient(client)) {
          setResponse({ client, status: next });
          setError('');
        }
      })
      .catch((cause) => {
        if (active && isCurrentClient(client)) setError(backendMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [client, isCurrentClient]);

  async function remove() {
    if (busy || !isCurrentClient(client)) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await client.disconnectGoogle();
      if (!isMounted() || !isCurrentClient(client)) return;
      setMessage(
        result.provider_revoked === false
          ? 'DriveMate 연결을 해제했어요. Google 계정에서도 앱 권한을 확인해 주세요.'
          : 'Google 캘린더 연결을 해제했어요.',
      );
      await refresh();
    } catch (cause) {
      if (isMounted() && isCurrentClient(client)) setError(backendMessage(cause));
    } finally {
      if (isMounted() && isCurrentClient(client)) {
        setBusy(false);
        setDisconnect(false);
      }
    }
  }
  const calendar = status?.providers.google_calendar;
  const connected = calendar?.mode === 'live' && calendar.connected;
  return (
    <Card style={shared.stack}>
      <SectionTitle title="Google 캘린더" />
      {error ? <Notice title={error} tone="error" /> : null}
      {message ? <Notice title={message} /> : null}
      {connected ? (
        <>
          <Chip label="연결됨" />
          <Button title="일정 불러오기" onPress={() => router.push('/plan')} variant="secondary" />
          {disconnect ? (
            <View style={shared.stack}>
              <Notice
                title="캘린더 연결을 해제할까요?"
                body="이미 만든 이동 계획은 유지돼요."
                tone="warning"
              />
              <Button
                title="Google 연결 해제 확정"
                onPress={remove}
                loading={busy}
                variant="danger"
              />
              <Button
                title="Google 연결 해제 취소"
                onPress={() => setDisconnect(false)}
                disabled={busy}
                variant="ghost"
              />
            </View>
          ) : (
            <Button
              title="Google 캘린더 연결 해제"
              onPress={() => setDisconnect(true)}
              disabled={busy}
              variant="ghost"
            />
          )}
        </>
      ) : calendar?.mode === 'live' && calendar.configured ? (
        <GoogleSignIn
          link
          title="Google 캘린더 연결하기"
          description="Google 동의 화면에서 캘린더 읽기를 허용해 주세요."
          disabled={busy}
          onAuthenticated={() => {
            setMessage('');
            setDisconnect(false);
            void refresh();
          }}
        />
      ) : (
        <Text style={shared.muted}>
          {busy || (!calendar && !error)
            ? '연결 상태를 확인하고 있어요.'
            : '캘린더 연결을 사용할 수 없어요. 잠시 후 다시 확인해 주세요.'}
        </Text>
      )}
      {error || !calendar ? (
        <Button
          title="연결 상태 다시 확인"
          onPress={refresh}
          loading={busy || (!calendar && !error)}
          variant="ghost"
        />
      ) : null}
    </Card>
  );
}
