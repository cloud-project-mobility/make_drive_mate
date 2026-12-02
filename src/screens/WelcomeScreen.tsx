import { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Button, C, Card, Icon, Notice, Screen, shared } from '../components/ui';
import GoogleSignIn from '../components/GoogleSignIn';
import { useApp } from '../state/AppProvider';
import { useBackend } from '../state/BackendProvider';
import { useWorkspaceAccess } from '../state/useWorkspaceAccess';

export default function WelcomeScreen() {
  const { dispatch, getCurrentState } = useApp();
  const { session, sessionNotice } = useBackend();
  const { localPreview } = useWorkspaceAccess();
  const [error, setError] = useState('');

  function enterGarage() {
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

  return (
    <Screen>
      <View style={s.content}>
        <View style={shared.row}>
          <View style={s.mark}>
            <Icon name="navigation" color="white" size={19} />
          </View>
          <Text style={s.brand}>DriveMate</Text>
        </View>
        <Card style={s.card}>
          <View style={s.cover}>
            <Image
              source={require('../../assets/vehicles/cutouts/avante-cn7-pe.png')}
              style={s.vehicle}
              resizeMode="contain"
              accessible={false}
            />
          </View>
          <View style={s.body}>
            <Text accessibilityRole="header" style={s.title}>
              {session ? '내 차로 시작하세요' : '로그인하세요'}
            </Text>
            {session ? (
              <Button title="차량 등록 계속하기" onPress={enterGarage} />
            ) : (
              <>
                {sessionNotice ? <Notice title={sessionNotice} /> : null}
                <GoogleSignIn
                  title="Google 로그인"
                  description="캘린더 읽기를 허용하면 일정의 장소로 길안내를 시작할 수 있어요."
                  onAuthenticated={enterGarage}
                />
                <View style={s.emailLinks}>
                  <Button
                    title="이메일로 로그인"
                    variant="ghost"
                    onPress={() => router.push('/settings?onboarding=1&mode=login')}
                  />
                  <Button
                    title="계정 만들기"
                    variant="ghost"
                    testID="start-account"
                    onPress={() => router.push('/settings?onboarding=1&mode=register')}
                  />
                </View>
              </>
            )}
            {error ? <Notice title={error} tone="error" /> : null}
          </View>
        </Card>
        {localPreview && !session && (
          <View style={shared.stack}>
            <Button
              title="예시 차량으로 둘러보기"
              variant="secondary"
              testID="start-demo"
              onPress={() => startLocal(true)}
            />
            <Button
              title="내 차량으로 시작하기"
              variant="ghost"
              testID="start-local"
              onPress={() => startLocal(false)}
            />
          </View>
        )}
      </View>
    </Screen>
  );
}

const s = StyleSheet.create({
  content: { width: '100%', maxWidth: 440, alignSelf: 'center', gap: 18, paddingVertical: 12 },
  mark: {
    borderRadius: 10,
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.primary,
  },
  brand: { color: C.ink, fontSize: 23, fontWeight: '700', letterSpacing: -0.7 },
  card: { padding: 0, overflow: 'hidden' },
  cover: {
    backgroundColor: '#EAF0FB',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
  },
  vehicle: { width: '82%', height: 114 },
  body: { padding: 22, gap: 16 },
  title: { color: C.ink, fontSize: 29, fontWeight: '700', lineHeight: 39, letterSpacing: -1 },
  emailLinks: {
    flexDirection: 'row',
    justifyContent: 'center',
    flexWrap: 'wrap',
    borderTopWidth: 1,
    borderColor: C.line,
    paddingTop: 4,
  },
});
