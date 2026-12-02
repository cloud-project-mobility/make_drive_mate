import { useEffect, useState } from 'react';
import { Linking, Platform, Share, Text, View } from 'react-native';
import { Button, Card, shared } from '../components/ui';
import { currentDeviceLocation, type DeviceFix } from '../services/currentDeviceLocation';
import { consultationVehicleIdentity } from '../domain/aiConsultation';
import type { Vehicle } from '../domain/types';
import { queryAssistant, type VehicleDocumentSource } from '../services/aiConsultation';
import { useApp } from '../state/AppProvider';
import { useBackend } from '../state/BackendProvider';
import { useWorkspaceAccess } from '../state/useWorkspaceAccess';

const advice = {
  crash: {
    label: '교통사고',
    steps: [
      '비상등을 켜세요. 움직일 수 있다면 주변을 살피고 안전한 곳에 정차하세요.',
      '고속도로에서는 나갈 길이 안전한지 확인하고 가드레일 밖으로 대피하세요. 부상·화재는 119, 교통사고 신고는 112에 연락하세요.',
    ],
    source: '행정안전부 사고 대처 안내',
    url: 'https://www.safetv.go.kr/base/video/view?idx=2757',
    match: /충돌|사고|대피/,
  },
  acceleration: {
    label: '의도치 않은 가속',
    steps: [
      '가속 페달에서 발을 떼고 브레이크 페달을 강하게 계속 밟으세요.',
      '차량을 제어하면서 안전한 곳에 정차하세요. 전자식 주차브레이크(EPB)의 비상 작동 방식은 차량 설명서에서 미리 확인하세요.',
    ],
    source: '한국교통안전공단 비상대응 요령',
    url: 'https://main.kotsa.or.kr/portal/bbs/report_view.do?bbscCode=report&bbscSeqn=18534&menuCode=05010200',
    match: /의도.*가속|비상.?제동|가속.?페달.*(걸림|고착)|EPB/,
  },
};
type Topic = keyof typeof advice;
export default function EmergencyHelp({ vehicleId }: { vehicleId?: string }) {
  const { state } = useApp();
  const { canOpenGarage } = useWorkspaceAccess();
  const vehicle = canOpenGarage
    ? state.vehicles.find((v) => v.id === (vehicleId ?? state.selectedVehicleId))
    : undefined;
  const [topic, setTopic] = useState<Topic>('crash');
  const [attempt, setAttempt] = useState(0);
  const [location, setLocation] = useState<{ fix?: DeviceFix; error?: string }>({});
  const [notice, setNotice] = useState('');
  const guide = advice[topic];
  useEffect(() => {
    const controller = new AbortController();
    void currentDeviceLocation(controller.signal).then(
      (fix) => {
        if (!controller.signal.aborted) setLocation({ fix });
      },
      (error) => {
        if (!controller.signal.aborted) setLocation({ error: error.message });
      },
    );
    return () => controller.abort();
  }, [attempt]);
  const fix = location.fix;
  const coordinate = fix ? `위도 ${fix.latitude.toFixed(5)}, 경도 ${fix.longitude.toFixed(5)}` : '';
  const measurement = fix
    ? new Date(fix.timestamp).toLocaleString('ko-KR') +
      (fix.accuracy === null ? ' · 정확도 미상' : ' · 오차 약 ' + Math.ceil(fix.accuracy) + 'm')
    : '';
  function open(url: string) {
    void Linking.openURL(url).catch(() =>
      setNotice(
        url.startsWith('tel:')
          ? '이 기기에서 전화 앱을 열 수 없어요. 휴대전화에서 ' + url.slice(4) + '번을 눌러 주세요.'
          : '링크를 열지 못했어요.',
      ),
    );
  }
  async function share() {
    if (!fix) return;
    const message = [
      'DriveMate에서 확인한 기기 위치',
      coordinate,
      measurement,
      `https://map.kakao.com/link/map/${fix.latitude},${fix.longitude}`,
    ].join('\n');
    try {
      if (Platform.OS !== 'web') await Share.share({ message });
      else if (navigator.share) await navigator.share({ text: message });
      else {
        await navigator.clipboard.writeText(message);
        setNotice('위치와 확인 시각을 복사했어요.');
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError'))
        setNotice('위의 좌표를 길게 눌러 복사하거나 읽어 주세요.');
    }
  }
  return (
    <View style={shared.stack}>
      <Text style={shared.muted}>
        운전 중에는 동승자가 조작해 주세요. 혼자라면 안전하게 정차한 뒤 사용하세요.
      </Text>
      <View style={shared.row}>
        <View style={{ flex: 1 }}>
          <Button
            title="119 구조·구급"
            icon="phone"
            variant="danger"
            onPress={() => open('tel:119')}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title="112 경찰"
            icon="phone"
            variant="secondary"
            onPress={() => open('tel:112')}
          />
        </View>
      </View>
      <Card style={shared.stack}>
        <Text accessibilityRole="header" style={shared.heading}>
          상황별 대처
        </Text>
        <View style={[shared.row, { flexWrap: 'wrap' }]}>
          {(Object.keys(advice) as Topic[]).map((t) => (
            <Button
              key={t}
              title={advice[t].label}
              variant={topic === t ? 'primary' : 'secondary'}
              onPress={() => setTopic(t)}
            />
          ))}
        </View>
        {guide.steps.map((step, i) => (
          <Text key={step} style={shared.text}>
            {i + 1}. {step}
          </Text>
        ))}
        <Text accessibilityRole="link" style={shared.muted} onPress={() => open(guide.url)}>
          {guide.source} ↗
        </Text>
      </Card>
      <Card style={shared.stack}>
        <Text accessibilityRole="header" style={shared.heading}>
          신고할 때 알려줄 위치
        </Text>
        {fix ? (
          <>
            <Text selectable style={shared.heading}>
              {coordinate}
            </Text>
            <Text selectable style={shared.muted}>
              {measurement}
            </Text>
          </>
        ) : (
          <Text style={shared.text}>{location.error || '이 기기의 위치를 확인하고 있어요…'}</Text>
        )}
        <Text style={shared.muted}>
          이 화면을 열었을 때의 기기 위치예요. 신고할 때 도로명·진행 방향이나 주변 표지판도 함께
          알려주세요.
        </Text>
        <View style={[shared.row, { flexWrap: 'wrap' }]}>
          <Button
            title="위치 다시 확인"
            variant="secondary"
            onPress={() => {
              setLocation({});
              setNotice('');
              setAttempt((n) => n + 1);
            }}
          />
          {fix && (
            <Button
              title="위치 공유"
              icon="share"
              variant="secondary"
              onPress={() => void share()}
            />
          )}
        </View>
      </Card>
      {vehicle && <Manual key={vehicle.id + topic} vehicle={vehicle} topic={topic} open={open} />}
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={shared.text}>
          {notice}
        </Text>
      )}
    </View>
  );
}
function Manual({
  vehicle,
  topic,
  open,
}: {
  vehicle: Vehicle;
  topic: Topic;
  open: (url: string) => void;
}) {
  const { client, session, isCurrentClient } = useBackend();
  const identity = consultationVehicleIdentity(vehicle);
  const [sources, setSources] = useState<VehicleDocumentSource[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const title =
    [identity.make, identity.model, identity.model_year].filter(Boolean).join(' · ') ||
    vehicle.model;
  const ad =
    identity.make === '현대' && identity.model === '아반떼' && identity.model_year === 2016;
  async function search() {
    if (!session || busy) return;
    setBusy(true);
    try {
      const result = await queryAssistant(client, {
        question: `안전하게 정차한 후 참고할 ${advice[topic].label} 관련 취급설명서 항목과 출처를 찾아주세요.`,
        context: { demo: false, vehicle: null, maintenance: [], next_plan: null },
        vehicle_identity: identity,
      });
      if (!isCurrentClient(client)) return;
      const found = (result.vehicle_rag?.sources ?? []).filter((s) => {
        const a = s.applicability;
        return (
          a.scope === 'model_specific' &&
          a.make === identity.make &&
          a.model === identity.model &&
          !!identity.model_year &&
          !!a.year_from &&
          identity.model_year >= a.year_from &&
          identity.model_year <= (a.year_to ?? a.year_from) &&
          (!a.fuel_types.length || (!!identity.fuel && a.fuel_types.includes(identity.fuel))) &&
          advice[topic].match.test(s.section + ' ' + s.excerpt)
        );
      });
      setSources(found);
      setStatus(found.length ? '' : '이 차종·연식과 상황에 맞는 설명서 항목을 찾지 못했어요.');
    } catch {
      setStatus('지금 설명서 검색에 연결할 수 없어요.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card style={shared.stack}>
      <Text style={shared.heading}>{title} 설명서</Text>
      {ad && (
        <Button
          title={topic === 'crash' ? '2016 아반떼 사고 시 조치 · 6-26' : '2016 아반떼 공식 설명서'}
          variant="secondary"
          onPress={() =>
            open(
              topic === 'crash'
                ? 'https://ownersmanual.hyundai.com/full_pdf/AD/2016/ko_KR#page=903'
                : 'https://ownersmanual.hyundai.com/manual/%EC%95%84%EB%B0%98%EB%96%BC?countryCode=A99&langCode=ko_KR&projCode=AD&year=2016',
            )
          }
        />
      )}
      {session && (
        <Button
          title="정차 후 내 차 설명서 검색"
          variant="secondary"
          loading={busy}
          onPress={() => void search()}
        />
      )}
      {!!status && <Text style={shared.muted}>{status}</Text>}
      {sources.map((s) => (
        <Text
          accessibilityRole="link"
          key={s.source_id}
          style={shared.text}
          onPress={() => open(s.source_uri)}
        >
          {s.document_title} · {s.section} ↗
        </Text>
      ))}
    </Card>
  );
}
