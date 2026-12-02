import { useState } from 'react';
import { Image, Platform, View, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Button, C, Card, Icon, Notice, Screen, shared } from '../components/ui';
import { useApp } from '../state/AppProvider';
import { useBackend } from '../state/BackendProvider';
import GoogleSignIn from '../components/GoogleSignIn';

export default function WelcomeScreen() {
  const native = Platform.OS !== 'web';
  const { dispatch, getCurrentState } = useApp();
  const { session } = useBackend();
  const [error, setError] = useState('');
  function googleAuthenticated() {
    if (!getCurrentState().onboarded) {
      const result = dispatch({ type: 'COMPLETE_ONBOARDING', demo: false });
      if (!result.ok) return setError(result.error ?? '다시 시도해 주세요.');
    }
    router.replace(getCurrentState().vehicles.length ? '/(tabs)' : '/vehicle?onboarding=1');
  }
  function startLocal(demo: boolean) {
    const result = dispatch({ type: 'COMPLETE_ONBOARDING', demo });
    if (!result.ok) return setError(result.error ?? '다시 시도해 주세요.');
    router.replace('/(tabs)');
  }
  function startAccount() {
    if (!session) {
      router.push('/settings?onboarding=1&mode=register');
      return;
    }
    const result = dispatch({ type: 'COMPLETE_ONBOARDING', demo: false });
    if (!result.ok) return setError(result.error ?? '다시 시도해 주세요.');
    router.replace('/vehicle?onboarding=1');
  }
  if (native) {
    return (
      <Screen>
        <View style={[s.content, s.nativeContent]}>
          <View style={shared.row}>
            <Icon name="navigation" color={C.primary} size={24} />
            <Text style={s.brand}>DriveMate</Text>
          </View>
          <View style={s.nativeHero}>
            <Text accessibilityRole="header" style={s.nativeTitle}>
              내 차 관리
            </Text>
            <Text style={s.heroCaption}>보유 비용부터 다음 이동까지</Text>
            <Image
              source={require('../../assets/vehicles/cutouts/avante-cn7-pe.png')}
              style={s.vehicle}
              accessible={false}
              resizeMode="contain"
            />
          </View>
          <View style={{ gap: 10 }}>
            {!session && <GoogleSignIn onAuthenticated={googleAuthenticated} />}
            {!session && (
              <Button
                title="이메일로 로그인"
                variant="secondary"
                onPress={() => router.push('/settings?onboarding=1&mode=login')}
              />
            )}
            <Button
              title={session ? '차량 등록 계속하기' : '회원가입'}
              variant={session ? 'primary' : 'secondary'}
              onPress={startAccount}
              testID="start-account"
            />
          </View>
          {!!error && <Notice title={error} tone="error" />}
          <View style={s.guest}>
            <Text style={s.guestTitle}>계정 없이 시작</Text>
            <Text style={shared.muted}>기록은 이 기기에 저장돼요.</Text>
            <Button
              title="예시 차량으로 둘러보기"
              variant="secondary"
              onPress={() => startLocal(true)}
              testID="start-demo"
            />
            <Button
              title="내 차량으로 시작하기"
              variant="ghost"
              onPress={() => startLocal(false)}
              testID="start-local"
            />
          </View>
        </View>
      </Screen>
    );
  }
  return (
    <Screen>
      <View style={s.content}>
        <View style={shared.row}>
          <Icon name="navigation" color={C.primary} size={26} />
          <Text style={s.brand}>DriveMate</Text>
        </View>
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={s.title}>
            Google로 연결하고, 내 차로 시작해요
          </Text>
          <Text style={shared.muted}>
            이름과 이메일을 연결하고, 동의한 Google 일정의 시간·장소로 다음 이동을 준비해요.
          </Text>
        </View>
        <Card style={{ gap: 20 }}>
          <View style={s.steps}>
            <Text style={s.currentStep}>1 Google 계정 연결</Text>
            <Icon name="chevron-right" size={16} color={C.muted} />
            <Text style={shared.muted}>2 차량 등록</Text>
          </View>
          {!session && <GoogleSignIn onAuthenticated={googleAuthenticated} />}
          <Button
            title={session ? '차량 등록 계속하기' : '계정 만들기'}
            icon="arrow-right"
            testID="start-account"
            variant={session ? 'primary' : 'secondary'}
            onPress={startAccount}
          />
          {!session && (
            <Button
              title="이미 계정이 있어요"
              variant="secondary"
              onPress={() => router.push('/settings?onboarding=1&mode=login')}
            />
          )}
        </Card>
        {!!error && <Notice title={error} tone="error" />}
        <View style={{ gap: 4 }}>
          <Button
            title="예시 차량으로 둘러보기"
            variant="ghost"
            onPress={() => startLocal(true)}
            testID="start-demo"
          />
          <Button
            title="내 차량으로 시작하기"
            variant="ghost"
            onPress={() => startLocal(false)}
            testID="start-local"
          />
          <Text style={s.localNote}>
            계정 없이 둘러보면 기록은 이 기기에만 저장돼요. 예시 차량은 실제 내 차량 정보가
            아니에요.
          </Text>
        </View>
      </View>
    </Screen>
  );
}

const s = StyleSheet.create({
  nativeContent: { gap: 20, paddingVertical: 8 },
  nativeHero: { padding: 22, paddingBottom: 8, borderRadius: 22, backgroundColor: '#182F68' },
  nativeTitle: { color: '#FFFFFF', fontSize: 30, lineHeight: 39, fontWeight: '800' },
  heroCaption: { color: '#D8E7FF', fontSize: 15, lineHeight: 24 },
  vehicle: { height: 112, width: '85%', alignSelf: 'flex-end' },
  guest: { gap: 8, borderTopWidth: 1, borderColor: C.line, paddingTop: 18 },
  guestTitle: { color: C.ink, fontSize: 17, fontWeight: '700' },
  content: { width: '100%', maxWidth: 520, alignSelf: 'center', gap: 28, paddingVertical: 24 },
  brand: { color: C.ink, fontWeight: '800', fontSize: 24 },
  title: { color: C.ink, fontSize: 28, lineHeight: 38, fontWeight: '700' },
  steps: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  currentStep: { color: C.primary, fontSize: 14, fontWeight: '700' },
  localNote: { color: C.muted, fontSize: 12, lineHeight: 20, textAlign: 'center' },
});
