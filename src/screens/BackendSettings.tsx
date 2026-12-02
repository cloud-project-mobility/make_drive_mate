import React, { useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, C, Card, Chip, Field, Icon, Notice, SectionTitle, shared } from '../components/ui';
import {
  BackendClient,
  BackendError,
  backendMessage,
  type BackendHealth,
  type ServerSnapshot,
} from '../services/backend';
import { useBackend } from '../state/BackendProvider';
import { useApp } from '../state/AppProvider';
import { parseStoredState } from '../domain/state';
import type { Settings } from '../domain/types';
import { cancelAllDepartures } from '../services/notifications';
import { replaceAfterPreparation } from '../services/stateReplacement';
import { useMounted } from '../services/useMounted';
import { useTripRecorder } from '../services/useTripRecorder';
import BackendIntegrations from './BackendIntegrations';
import { SettingsDisclosure } from '../components/SettingsDisclosure';
import GoogleSignIn from '../components/GoogleSignIn';

function AccountPasswordChange({ onChanged }: { onChanged: () => Promise<void> }) {
  const { client, isCurrentClient } = useBackend();
  const isMounted = useMounted();
  const [opened, setOpened] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isCurrent = () => isMounted() && isCurrentClient(client);
  function clear() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmation('');
    setError('');
  }
  async function change() {
    if (busy || !isCurrent()) return;
    setError('');
    if (!currentPassword || newPassword.length < 10 || newPassword.length > 128) {
      setError('현재 비밀번호와 10~128자의 새 비밀번호를 입력해 주세요.');
      return;
    }
    if (newPassword !== confirmation) {
      setError('새 비밀번호와 확인 입력이 일치하지 않아요.');
      return;
    }
    if (currentPassword === newPassword) {
      setError('현재 비밀번호와 다른 새 비밀번호를 입력해 주세요.');
      return;
    }
    setBusy(true);
    try {
      await client.changePassword(currentPassword, newPassword);
      if (!isCurrent()) return;
      clear();
      await onChanged();
    } catch (cause) {
      if (isCurrent()) setError(backendMessage(cause));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }
  return (
    <View style={shared.stack}>
      <Button
        title={opened ? '비밀번호 변경 취소' : '비밀번호 변경'}
        variant="secondary"
        disabled={busy}
        onPress={() => {
          clear();
          setOpened(!opened);
        }}
      />
      {opened && (
        <>
          <Text style={shared.muted}>
            변경하면 모든 기기에서 로그아웃돼요. 새 비밀번호로 다시 로그인해 주세요.
          </Text>
          <Field
            label="현재 비밀번호"
            value={currentPassword}
            onChangeText={setCurrentPassword}
            secureTextEntry
            autoComplete="off"
            maxLength={128}
            editable={!busy}
          />
          <Field
            label="새 비밀번호"
            value={newPassword}
            onChangeText={setNewPassword}
            secureTextEntry
            autoComplete="off"
            maxLength={128}
            editable={!busy}
          />
          <Field
            label="새 비밀번호 확인"
            value={confirmation}
            onChangeText={setConfirmation}
            secureTextEntry
            autoComplete="off"
            maxLength={128}
            editable={!busy}
          />
          {error ? <Notice title={error} tone="error" /> : null}
          <Button title="비밀번호 변경 확정" onPress={change} loading={busy} />
        </>
      )}
    </View>
  );
}

function ServerBackup({ onRestored }: { onRestored: (settings: Settings) => void }) {
  const { client, isCurrentClient } = useBackend();
  const { state, dispatch } = useApp();
  const recorder = useTripRecorder();
  const isMounted = useMounted();
  const isCurrent = () => isMounted() && isCurrentClient(client);
  const [snapshot, setSnapshot] = useState<ServerSnapshot | null>(null);
  const [confirm, setConfirm] = useState<'upload' | 'restore' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const blocked = !!state.activeTrip || recorder.status === 'requesting';
  async function inspect() {
    setBusy(true);
    setError('');
    setMessage('');
    setConfirm(null);
    setSnapshot(null);
    try {
      const next = await client.snapshot();
      if (!isCurrent()) return;
      if (!Number.isInteger(next.revision) || next.revision < 0)
        throw new Error('서버 백업 버전이 올바르지 않아요.');
      if (next.state !== null) {
        const parsed = parseStoredState(JSON.stringify(next.state));
        if (!parsed.ok) throw new Error(parsed.error);
        if (!parsed.state.onboarded || parsed.state.activeTrip)
          throw new Error('완료된 기기 데이터만 복원할 수 있어요.');
      }
      setSnapshot(next);
      if (!next.state) setMessage('이 계정에는 아직 서버 백업이 없어요.');
    } catch (cause) {
      if (isCurrent()) setError(backendMessage(cause));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }
  async function transfer() {
    if (!snapshot || !confirm || busy || blocked || !isCurrent()) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (confirm === 'upload') {
        const next = await client.upload(state, snapshot.revision);
        if (!isCurrent()) return;
        setSnapshot(next);
        setMessage(`서버 백업 버전 ${next.revision}에 저장했어요.`);
      } else if (snapshot.state) {
        const restored = snapshot.state;
        const result = await replaceAfterPreparation(
          cancelAllDepartures,
          () => isCurrent() && !recorder.isBusy(),
          () => dispatch({ type: 'IMPORT_DATA', state: restored }, { expectedState: state }),
        );
        if (!isCurrent()) return;
        if (!result.ok) throw new Error(result.error);
        onRestored(snapshot.state.settings);
        setMessage('서버 백업을 기기에 복원했어요. 필요한 출발 알림을 다시 켜 주세요.');
      }
    } catch (cause) {
      if (isCurrent()) {
        setError(backendMessage(cause));
        setSnapshot(null);
      }
    } finally {
      if (isCurrent()) {
        setBusy(false);
        setConfirm(null);
      }
    }
  }
  return (
    <View style={shared.stack}>
      <Text style={shared.muted}>
        자동 동기화는 하지 않아요. 계정을 바꿔도 기기 기록은 유지되므로 업로드 전에 내용을 확인해
        주세요. 현재 기기의 차량·일정·주행·점검 기록을 이 서버에 함께 보관합니다.
      </Text>
      {error ? <Notice title={error} tone="error" /> : null}
      {message ? <Notice title={message} /> : null}
      <Button
        title="서버 백업 확인"
        onPress={inspect}
        loading={busy && !confirm}
        disabled={busy}
        variant="secondary"
      />
      {snapshot && (
        <>
          <Text style={shared.muted}>
            서버 버전 {snapshot.revision} ·{' '}
            {snapshot.state
              ? `차량 ${snapshot.state.vehicles.length}대 · 계획 ${snapshot.state.plans.length}개 · 주행 ${snapshot.state.trips.length}개`
              : '저장 데이터 없음'}
          </Text>
          {snapshot.updated_at && (
            <Text style={shared.muted}>
              저장 시각: {new Date(snapshot.updated_at).toLocaleString('ko-KR')}
            </Text>
          )}
          {confirm ? (
            <>
              <Notice
                title={
                  confirm === 'upload'
                    ? '현재 기기 데이터로 서버 백업을 바꿀까요?'
                    : '서버 백업으로 현재 기기 데이터를 바꿀까요?'
                }
                body={
                  confirm === 'upload'
                    ? '다른 기기가 먼저 저장했다면 덮어쓰지 않고 다시 확인하도록 안내해요.'
                    : '현재 기기의 차량과 기록을 교체하고 출발 알림을 해제해요. 필요한 데이터는 먼저 파일로 백업해 주세요.'
                }
                tone="warning"
              />
              <Button
                title={confirm === 'upload' ? '서버에 저장 확정' : '기기에 복원 확정'}
                onPress={transfer}
                disabled={blocked}
                loading={busy}
              />
              <Button
                title="서버 백업 작업 취소"
                onPress={() => setConfirm(null)}
                disabled={busy}
                variant="ghost"
              />
            </>
          ) : (
            <>
              <Button
                title="현재 기기 데이터를 서버에 저장"
                onPress={() => setConfirm('upload')}
                disabled={blocked || busy}
                variant="secondary"
              />
              {snapshot.state && (
                <Button
                  title="서버 백업을 기기에 복원"
                  onPress={() => setConfirm('restore')}
                  disabled={blocked || busy}
                  variant="secondary"
                />
              )}
            </>
          )}
        </>
      )}
      {blocked && (
        <Text style={shared.muted}>
          주행 기록과 위치 권한 요청을 마친 뒤 서버 백업을 저장하거나 복원해 주세요.
        </Text>
      )}
    </View>
  );
}

export default function BackendSettings({
  onRestored,
  initialMode = 'login',
  onAuthenticated,
  onSignedOut,
}: {
  onRestored: (settings: Settings) => void;
  initialMode?: 'register' | 'login';
  onAuthenticated?: (mode: 'register' | 'login' | 'google') => void;
  onSignedOut?: () => void;
}) {
  const backend = useBackend();
  const isMounted = useMounted();
  const serviceWebsite = backend.url.startsWith('https://');
  const [showServerSettings, setShowServerSettings] = useState(false);
  const [authMode, setAuthMode] = useState(initialMode);
  const mobileForm = Platform.OS === 'android' && !backend.session;
  const passwordInput = useRef<TextInput>(null);
  const [draftUrl, setUrl] = useState<string | null>(null);
  const url = draftUrl ?? backend.url;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [health, setHealth] = useState<BackendHealth | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function connect() {
    setBusy(true);
    setError('');
    setMessage('');
    setHealth(null);
    try {
      if (url !== backend.url) {
        await backend.configure(url);
        setUrl(null);
      }
      const next = await new BackendClient(url).health();
      if (next.status !== 'ok' || !['mock', 'disconnected', 'live'].includes(next.provider_mode))
        throw new Error('DriveMate 서버의 상태 응답을 확인할 수 없어요.');
      setHealth(next);
      setMessage(
        serviceWebsite
          ? '서비스에 연결했어요. DriveMate 계정으로 로그인해 주세요.'
          : '서버 응답을 확인했어요. 아래에서 로컬 서버 계정을 사용할 수 있어요.',
      );
    } catch (cause) {
      setError(backendMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function authenticate() {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (url !== backend.url) throw new Error('변경한 서버 주소를 먼저 연결 확인해 주세요.');
      if (!email.trim() || !password) throw new Error('계정 이메일과 비밀번호를 입력해 주세요.');
      if (authMode === 'register' && password.length < 10)
        throw new Error('새 계정은 10자 이상의 비밀번호를 입력해 주세요.');
      await backend.authenticate(authMode, email, password);
      if (!isMounted()) return;
      setPassword('');
      setAuthMode('login');
      setMessage(
        serviceWebsite
          ? authMode === 'register'
            ? 'DriveMate 회원가입을 마치고 로그인했어요.'
            : 'DriveMate에 로그인했어요.'
          : '로컬 서버 계정에 로그인했어요. Google·현대 계정 연결과는 별개예요.',
      );
      onAuthenticated?.(authMode);
    } catch (cause) {
      const accountErrors: Record<string, string> = {
        invalid_credentials:
          'DriveMate에 가입한 이메일과 비밀번호를 확인해 주세요. 로컬 PC 계정은 자동으로 연결되지 않아요.',
        email_exists: '이미 가입한 이메일이에요. 로그인을 선택해 주세요.',
        email_reserved:
          '이 이메일은 별도 계정 설정이 필요해요. 운영자에게 최초 로그인 안내를 요청해 주세요.',
      };
      setError(
        serviceWebsite && cause instanceof BackendError
          ? (accountErrors[cause.code] ?? backendMessage(cause))
          : backendMessage(cause),
      );
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setBusy(true);
    setError('');
    setMessage('');
    setPassword('');
    try {
      await backend.logout();
      setMessage('로그아웃했어요. 기기 데이터는 유지돼요.');
    } catch (cause) {
      setError(
        backendMessage(cause) + ' 기기에서는 로그아웃했지만 서버 세션 해제는 확인하지 못했어요.',
      );
    } finally {
      onSignedOut?.();
      setBusy(false);
    }
  }
  return (
    <View style={shared.stack}>
      <Card style={shared.stack}>
        {mobileForm ? (
          <>
            <View style={a.brand}>
              <View style={a.brandMark}>
                <Icon name="navigation" size={19} color="#FFFFFF" />
              </View>
              <Text style={a.brandText}>DriveMate</Text>
            </View>
            <View style={a.intro}>
              <Text accessibilityRole="header" style={a.heading}>
                {authMode === 'register' ? '계정 만들기' : '내 계정 로그인'}
              </Text>
              <Text style={shared.muted}>
                {authMode === 'register'
                  ? '사용할 이메일과 비밀번호를 입력해 주세요.'
                  : 'DriveMate에 가입한 이메일로 로그인해요.'}
              </Text>
            </View>
            <View style={a.tabs} accessibilityRole="tablist">
              {(['login', 'register'] as const).map((mode) => (
                <Pressable
                  key={mode}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: authMode === mode, disabled: busy }}
                  disabled={busy}
                  onPress={() => {
                    if (authMode === mode) return;
                    setAuthMode(mode);
                    setPassword('');
                    setError('');
                    setMessage('');
                  }}
                  style={[a.tab, authMode === mode && a.tabSelected]}
                >
                  <Text style={[a.tabLabel, authMode === mode && a.tabLabelSelected]}>
                    {mode === 'login' ? '로그인' : '회원가입'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : (
          <SectionTitle
            title={backend.session ? '계정 정보' : authMode === 'register' ? '회원가입' : '로그인'}
          />
        )}
        {error ? <Notice title={error} tone="error" /> : null}
        {message ? <Notice title={message} /> : null}
        {backend.sessionNotice ? <Notice title={backend.sessionNotice} tone="warning" /> : null}
        {backend.session ? (
          <>
            {backend.session.user.name ? (
              <Text style={shared.heading}>{backend.session.user.name}</Text>
            ) : null}
            <Text style={shared.heading}>{backend.session.user.email}</Text>
            {backend.session.user.auth_provider === 'google' ? (
              <>
                <Chip label="Google 계정으로 로그인됨" />
                {backend.session.user.family_name || backend.session.user.given_name ? (
                  <Text style={shared.muted}>
                    성: {backend.session.user.family_name || '제공되지 않음'} · 이름:{' '}
                    {backend.session.user.given_name || '제공되지 않음'}
                  </Text>
                ) : null}
              </>
            ) : (
              <GoogleSignIn
                link
                disabled={busy}
                onAuthenticated={() => onAuthenticated?.('google')}
              />
            )}
            <Text style={shared.muted}>
              로그인되어 있어요. 앱을 다시 열면 다시 로그인해 주세요.
            </Text>
            <Button
              title={serviceWebsite ? '로그아웃' : '로컬 서버 로그아웃'}
              onPress={logout}
              disabled={busy}
              variant="ghost"
            />
          </>
        ) : (
          <>
            <GoogleSignIn
              disabled={busy || url !== backend.url}
              onAuthenticated={() => onAuthenticated?.('google')}
            />
            {!mobileForm && (
              <Text style={shared.muted}>
                기존 DriveMate 계정은 아래 이메일·비밀번호로 로그인한 뒤 Google 계정을 연결할 수
                있어요.
              </Text>
            )}
            <Field
              label={
                serviceWebsite
                  ? mobileForm
                    ? '이메일'
                    : 'DriveMate 계정 이메일'
                  : '테스트 계정 이메일'
              }
              placeholder={mobileForm ? 'name@example.com' : undefined}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType={mobileForm ? 'next' : undefined}
              onSubmitEditing={mobileForm ? () => passwordInput.current?.focus() : undefined}
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoComplete="off"
              maxLength={254}
              editable={!busy}
            />
            <Field
              label={
                serviceWebsite
                  ? mobileForm
                    ? '비밀번호'
                    : 'DriveMate 계정 비밀번호'
                  : '테스트 계정 비밀번호'
              }
              inputRef={passwordInput}
              returnKeyType={mobileForm ? 'go' : undefined}
              onSubmitEditing={mobileForm ? authenticate : undefined}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="off"
              maxLength={128}
              editable={!busy}
              hint={authMode === 'register' ? '10자 이상의 비밀번호를 사용해 주세요.' : undefined}
            />
            <Button
              title={
                authMode === 'register'
                  ? serviceWebsite
                    ? '회원가입'
                    : '로컬 테스트 계정 만들기'
                  : serviceWebsite
                    ? '로그인'
                    : '로컬 서버 로그인'
              }
              onPress={authenticate}
              loading={busy}
              disabled={busy}
            />
            {!mobileForm && (
              <Button
                title={authMode === 'register' ? '로그인으로 전환' : '회원가입으로 전환'}
                variant="ghost"
                disabled={busy}
                onPress={() => {
                  setAuthMode(authMode === 'register' ? 'login' : 'register');
                  setError('');
                  setMessage('');
                }}
              />
            )}
            {!mobileForm && (
              <Text style={shared.muted}>비밀번호와 로그인 토큰은 기기에 저장하지 않아요.</Text>
            )}
          </>
        )}
        {backend.editableServer && (
          <Button
            title={
              mobileForm
                ? showServerSettings
                  ? '연결 설정 닫기'
                  : '연결 설정'
                : showServerSettings
                  ? '서버 설정 접기'
                  : '서버 설정 펼치기'
            }
            onPress={() => setShowServerSettings(!showServerSettings)}
            disabled={busy}
            variant="ghost"
          />
        )}
        {backend.editableServer && showServerSettings && (
          <View style={shared.stack}>
            <Text style={shared.muted}>
              안내받은 경우에만 주소를 변경해 주세요. 주소가 바뀌면 계정과 데이터도 달라져요.
            </Text>
            <Field
              label="백엔드 서버 주소"
              value={url}
              onChangeText={(value) => {
                setUrl(value);
                setHealth(null);
              }}
              editable={!backend.session && !busy}
              keyboardType="url"
              autoCorrect={false}
            />
            <Button
              title="서버 연결 확인"
              onPress={connect}
              loading={busy && !backend.session}
              disabled={busy}
              variant="secondary"
            />
            {health && (
              <Chip
                label={
                  health.provider_mode === 'mock'
                    ? '서버 연결됨 · 외부 데이터는 예시'
                    : health.provider_mode === 'disconnected'
                      ? '서버 연결됨 · 외부 연동 꺼짐'
                      : '서버 연결됨 · 외부 연동 모드'
                }
              />
            )}
            {health?.location_relay_enabled === false && (
              <Text style={shared.muted}>이 서버에서는 기기 간 위치 공유를 지원하지 않아요.</Text>
            )}
          </View>
        )}
      </Card>
      {backend.session && (
        <View key={backend.url + ':' + backend.session.user.id} style={shared.stack}>
          <SettingsDisclosure
            title="계정 보안"
            description={
              backend.session.user.auth_provider === 'google'
                ? '계정 ID 확인 · Google 로그인'
                : '계정 ID 확인 · 비밀번호 변경'
            }
          >
            <Text style={shared.muted}>DriveMate 계정 ID</Text>
            <Text selectable style={shared.text}>
              {backend.session.user.id}
            </Text>
            {backend.session.user.auth_provider !== 'google' ? (
              <AccountPasswordChange
                onChanged={async () => {
                  setPassword('');
                  setError('');
                  setMessage(
                    '비밀번호를 변경했어요. 모든 기기에서 로그아웃되었으니 새 비밀번호로 로그인해 주세요.',
                  );
                  try {
                    await backend.logout();
                  } finally {
                    onSignedOut?.();
                  }
                }}
              />
            ) : (
              <Text style={shared.muted}>로그인 정보는 Google 계정에서 관리해요.</Text>
            )}
          </SettingsDisclosure>
          <SettingsDisclosure title="외부 서비스 연결" description="지도·일정·차량 연동 상태">
            <BackendIntegrations />
          </SettingsDisclosure>
          <SettingsDisclosure
            title="계정별 서버 백업"
            description="기기 기록을 직접 저장하거나 복원"
          >
            <ServerBackup onRestored={onRestored} />
          </SettingsDisclosure>
        </View>
      )}
    </View>
  );
}

const a = StyleSheet.create({
  brand: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  brandMark: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: C.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandText: { color: C.ink, fontSize: 19, fontWeight: '800' },
  intro: { gap: 4 },
  heading: { color: C.ink, fontSize: 27, fontWeight: '800', lineHeight: 36 },
  tabs: { flexDirection: 'row', padding: 3, backgroundColor: C.bg, borderRadius: 12 },
  tab: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 10 },
  tabSelected: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.line },
  tabLabel: { color: C.muted, fontSize: 15, fontWeight: '600' },
  tabLabelSelected: { color: C.primary, fontWeight: '700' },
});
