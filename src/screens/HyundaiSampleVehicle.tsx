import { useRef, useState } from 'react';
import { Text } from 'react-native';
import { Button, Card, Notice, SectionTitle, shared } from '../components/ui';
import { BackendError } from '../services/backend';
import { previewHyundaiSample, type HyundaiSamplePreview } from '../services/hyundaiSample';
import { useMounted } from '../services/useMounted';
import { useBackend } from '../state/BackendProvider';

export function SampleContent({
  onPreview,
}: {
  onPreview: (preview: HyundaiSamplePreview) => void;
}) {
  const { client, isCurrentClient } = useBackend();
  const mounted = useMounted();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = () => mounted() && isCurrentClient(client);
  async function load() {
    if (pending.current || !current()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      // The provider supplies mileage only. App category and identity are chosen in the next form.
      const preview = await previewHyundaiSample(client, 'ICE');
      if (current()) onPreview(preview);
    } catch (cause) {
      if (!current()) return;
      setError(
        cause instanceof BackendError && cause.status === 403
          ? '현재 계정은 현대 개발자 API 샘플을 사용할 수 없어요.'
          : cause instanceof BackendError && cause.status === 503
            ? '현대 API에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.'
            : cause instanceof Error
              ? cause.message
              : '차량 정보를 불러오지 못했어요.',
      );
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  }
  return (
    <Card style={shared.stack}>
      <SectionTitle title="현대 계정 연동" />
      <Text style={shared.text}>
        이 계정은 현대 개발자 API의 샘플 차량 정보를 불러와요. 내 실차 정보는 아니에요.
      </Text>
      <Text style={shared.muted}>누적 주행거리와 차량 정보를 자동으로 채워요. 확인 후 등록해 주세요.</Text>
      <Button title="현대 API로 차량 정보 불러오기" onPress={load} disabled={busy} loading={busy} />
      {error ? <Notice title={error} tone="error" /> : null}
    </Card>
  );
}
