import { useEffect, useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { Button, Card, Field, Notice, SectionTitle, shared } from '../components/ui';
import type { Vehicle } from '../domain/types';
import { BackendError, backendMessage } from '../services/backend';
import {
  confirmHyundaiOwner,
  hyundaiOwnerAuthorization,
  hyundaiRegistrationMode,
  importHyundaiOwnerVehicle,
  listHyundaiOwnerVehicles,
  type HyundaiOwnerVehicle,
} from '../services/hyundaiRegistration';
import { useMounted } from '../services/useMounted';
import { useBackend } from '../state/BackendProvider';
import { SampleContent } from './HyundaiSampleVehicle';
import { importHyundaiMockVehicle } from '../services/hyundaiMock';

function failure(cause: unknown) {
  if (cause instanceof BackendError) {
    if (cause.status === 404 || cause.status === 405)
      return '이 서버는 현대 차량 등록을 아직 지원하지 않아요. 직접 입력으로 등록할 수 있어요.';
    if (cause.code === 'hyundai_owner_unconfigured')
      return '현대 계정 연결을 준비 중이에요. 직접 입력으로 등록할 수 있어요.';
    if (cause.code === 'hyundai_invalid_confirmation')
      return '확인 코드를 다시 확인해 주세요. 10분이 지났거나 5회 틀렸다면 현대 계정 연결을 다시 시작해 주세요.';
    if (cause.status === 401) return '로그인이 만료됐어요. 다시 로그인해 주세요.';
    return backendMessage(cause);
  }
  return cause instanceof Error ? cause.message : '현대 차량 정보를 불러오지 못했어요.';
}

function OwnerImport({ onImported }: { onImported: (vehicle: Vehicle) => void }) {
  const { client, isCurrentClient } = useBackend();
  const mounted = useMounted();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cars, setCars] = useState<HyundaiOwnerVehicle[] | null>(null);
  const [authorizationUrl, setAuthorizationUrl] = useState('');
  const [needsConsent, setNeedsConsent] = useState(false);
  const [code, setCode] = useState('');
  const current = () => mounted() && isCurrentClient(client);

  async function refresh() {
    if (pending.current || !current()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setAuthorizationUrl('');
    setCars(null);
    try {
      const vehicles = await listHyundaiOwnerVehicles(client);
      if (current()) {
        setCars(vehicles);
        setNeedsConsent(false);
      }
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof BackendError && cause.code === 'hyundai_consent_required') {
        setNeedsConsent(true);
      } else {
        setError(failure(cause));
      }
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  }

  const initialRefresh = useRef(refresh);
  useEffect(() => {
    void initialRefresh.current();
  }, []);

  async function prepareConsent() {
    if (pending.current || !current()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const url = await hyundaiOwnerAuthorization(client);
      if (current()) setAuthorizationUrl(url);
    } catch (cause) {
      if (current()) setError(failure(cause));
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  }

  async function openConsent() {
    if (!authorizationUrl || !current()) return;
    setAuthorizationUrl('');
    try {
      await Linking.openURL(authorizationUrl);
    } catch {
      if (current()) {
        setAuthorizationUrl(authorizationUrl);
        setError('현대 로그인 화면을 열지 못했어요. 다시 시도해 주세요.');
      }
    }
  }

  async function confirmConsent() {
    if (pending.current || !current()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await confirmHyundaiOwner(client, code);
    } catch (cause) {
      if (current()) setError(failure(cause));
      return;
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
    if (!current()) return;
    setCode('');
    setNeedsConsent(false);
    await refresh();
  }

  async function importCar(car: HyundaiOwnerVehicle) {
    if (pending.current || !current()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const vehicle = await importHyundaiOwnerVehicle(client, car.id);
      if (current()) onImported(vehicle);
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof BackendError && cause.code === 'hyundai_consent_required') {
        setCars(null);
        setNeedsConsent(true);
        setError('현대 계정을 다시 연결해 주세요.');
      } else {
        setError(failure(cause));
      }
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  }
  return (
    <Card style={shared.stack}>
      <SectionTitle title="내 현대 차량" />
      {busy && <Text style={shared.muted}>현대 차량 정보를 확인하고 있어요.</Text>}
      {needsConsent && (
        <View style={shared.stack}>
          {authorizationUrl ? (
            <Button title="현대 계정 로그인·동의" onPress={openConsent} disabled={busy} />
          ) : (
            <Button title="현대 계정 연결 시작" onPress={prepareConsent} disabled={busy} />
          )}
          <Field
            label="현대 연결 확인 코드"
            hint="현대 로그인과 정보 제공 동의를 마치면 브라우저에 표시돼요."
            value={code}
            onChangeText={(text) => setCode(text.replace(/\D/g, '').slice(0, 8))}
            keyboardType="number-pad"
            maxLength={8}
          />
          <Button
            title="코드 확인하고 차량 불러오기"
            onPress={confirmConsent}
            disabled={busy || code.length !== 8}
          />
        </View>
      )}
      {cars?.length === 0 && <Notice title="이 현대 계정에서 가져올 수 있는 차량이 없어요." />}
      {cars?.map((car) => (
        <View key={car.id} style={shared.stack}>
          <Text style={shared.heading}>{car.name}</Text>
          {car.model !== car.name && <Text style={shared.muted}>{car.model}</Text>}
          {car.powertrain ? (
            <Button
              title={`${car.name} 가져와 등록`}
              onPress={() => importCar(car)}
              disabled={busy}
            />
          ) : (
            <Text style={shared.muted}>이 구동 방식은 자동 등록을 지원하지 않아요.</Text>
          )}
        </View>
      ))}
      {!!error && <Notice title={error} tone="error" />}
      {!needsConsent && (error || cars !== null) ? (
        <Button
          title="내 현대 차량 다시 확인"
          onPress={refresh}
          variant="secondary"
          disabled={busy}
        />
      ) : null}
    </Card>
  );
}

function MockImport({ onImported }: { onImported?: (vehicle: Vehicle) => void }) {
  const { client, session, isCurrentClient } = useBackend();
  const mounted = useMounted();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function importVehicle() {
    if (pending.current || !isCurrentClient(client)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await importHyundaiMockVehicle(client);
      if (!mounted() || !isCurrentClient(client)) return;
      if (onImported) onImported(result.vehicle);
      else
        setMessage('계정에 Mock 아반떼가 저장되어 있어요. 계정 차량 불러오기로 확인할 수 있어요.');
    } catch (cause) {
      if (mounted() && isCurrentClient(client)) setError(failure(cause));
    } finally {
      pending.current = false;
      if (mounted() && isCurrentClient(client)) setBusy(false);
    }
  }
  return (
    <Card style={shared.stack}>
      <SectionTitle title="현대 Mock 차량" />
      <Text style={shared.muted}>
        이 계정은 2016년형 아반떼 AD의 가상 데이터를 사용해요. 실제 현대 차량 조회나 연결은 하지
        않아요.
      </Text>
      {session?.user.auth_provider === 'google' ? (
        <Button title="Mock 아반떼 가져오기" onPress={importVehicle} disabled={busy} />
      ) : (
        <Notice title="Mock 차량을 불러오려면 Google 계정으로 로그인해 주세요." />
      )}
      {!!message && <Notice title={message} />}
      {!!error && <Notice title={error} tone="error" />}
    </Card>
  );
}

function AccountImport({ onImported }: { onImported?: (vehicle: Vehicle) => void }) {
  const { client, isCurrentClient } = useBackend();
  const [mode, setMode] = useState<'sample' | 'owner' | 'mock' | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void hyundaiRegistrationMode(client).then(
      (value) => {
        if (active && isCurrentClient(client)) setMode(value);
      },
      (cause) => {
        if (active && isCurrentClient(client)) setError(failure(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, client, isCurrentClient]);
  if (mode === 'sample') return <SampleContent onImported={onImported} />;
  if (mode === 'mock') return <MockImport onImported={onImported} />;
  // The existing garage shortcut is for retrieving a previously saved sample.
  if (!onImported) return null;
  if (mode === 'owner') return <OwnerImport onImported={onImported} />;
  if (error)
    return (
      <View style={shared.stack}>
        <Notice title={error} tone="error" />
        <Button
          title="다시 확인"
          onPress={() => {
            setError('');
            setAttempt((previous) => previous + 1);
          }}
          variant="secondary"
        />
      </View>
    );
  return <Text style={shared.muted}>계정의 차량 연동 방식을 확인하고 있어요.</Text>;
}

export default function HyundaiRegistration({
  onImported,
}: {
  onImported?: (vehicle: Vehicle) => void;
}) {
  const { url, session } = useBackend();
  if (!session) return null;
  return (
    <AccountImport
      key={`${url}:${session.user.id}:${session.expires_at}`}
      onImported={onImported}
    />
  );
}
