import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { DriveMateMark, WelcomeMap } from '../components/WelcomeMap';
import { router } from 'expo-router';
import { Button, Icon, Notice } from '../components/ui';
import GoogleSignIn from '../components/GoogleSignIn';
import { useApp } from '../state/AppProvider';
import { useBackend } from '../state/BackendProvider';
import { useWorkspaceAccess } from '../state/useWorkspaceAccess';

export default function WelcomeScreen() {
  const { dispatch, getCurrentState } = useApp();
  const { session, sessionNotice, sessionRetryable, retrySession } = useBackend();
  const { localPreview } = useWorkspaceAccess();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const canvasHeight = width > 600 ? Math.min(height, 844) : height;
  const mapHeight = Math.max(
    235,
    Math.min(478, (canvasHeight - insets.top - insets.bottom) * 0.565),
  );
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
    <ScrollView style={s.page} contentContainerStyle={s.scroll}>
      <StatusBar style="light" />
      <View
        style={[
          s.canvas,
          {
            maxWidth: width > 600 ? 390 : 600,
            minHeight: canvasHeight,
            paddingBottom: Math.max(20, insets.bottom + 8),
          },
        ]}
      >
        <View style={{ height: mapHeight + insets.top }}>
          <WelcomeMap />
          <View style={[s.header, { top: insets.top + 26 }]}>
            <View style={s.identity}>
              <DriveMateMark />
              <View>
                <Text accessibilityRole="header" style={s.brand}>
                  DriveMate
                </Text>
                <Text style={s.brandCaption}>차량 가격 및 일정 관리</Text>
              </View>
            </View>
            <View style={s.badge}>
              <View style={s.dot} />
              <Text style={s.badgeText}>실시간 교통 예시</Text>
            </View>
          </View>
          <View style={[s.event, { top: insets.top + mapHeight * 0.43 }]}>
            <View style={s.clock}>
              <Icon name="clock" size={21} color="#C5D6FF" />
            </View>
            <View>
              <Text style={s.eventTitle}>15:00 강남 외부 미팅</Text>
              <Text style={s.time}>
                13:57 <Text style={s.accent}>출발 권장</Text>
              </Text>
            </View>
          </View>
        </View>
        <View style={s.panel}>
          <Text accessibilityRole="header" style={s.title}>
            늦기 전에,{'\n'}
            <Text style={s.accent}>먼저 알려줄게요.</Text>
          </Text>
          <Text style={s.description}>
            캘린더 일정과 교통 정보를 바탕으로 목적지에 맞는 출발 시간을 계산해요.
          </Text>
          <View style={s.actions}>
            {session ? (
              <Button title="차량 등록 계속하기" variant="white" onPress={enterGarage} />
            ) : (
              <>
                {sessionNotice ? <Notice title={sessionNotice} /> : null}
                {sessionRetryable ? (
                  <Button
                    title="저장된 로그인 다시 확인"
                    variant="glass"
                    onPress={() => {
                      void retrySession();
                    }}
                  />
                ) : null}
                <GoogleSignIn
                  onDark
                  title="Google로 계속하기"
                  description=""
                  onAuthenticated={enterGarage}
                />
                <Button
                  title="이메일로 로그인"
                  icon="mail"
                  variant="glass"
                  onPress={() => router.push('/settings?onboarding=1&mode=login')}
                />
                <View style={s.signup}>
                  <Text style={s.signupPrompt}>처음이세요?</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="계정 만들기"
                    testID="start-account"
                    onPress={() => router.push('/settings?onboarding=1&mode=register')}
                    style={s.signupButton}
                  >
                    <Text style={s.signupLink}>계정 만들기</Text>
                  </Pressable>
                </View>
                <View style={s.privacy}>
                  <Icon name="lock" size={13} color="#C4D1ED" />
                  <Text style={s.privacyText}>캘린더는 동의한 경우에만 연결해요</Text>
                </View>
              </>
            )}
            {error ? <Notice title={error} tone="error" /> : null}
          </View>
        </View>
        {localPreview && !session && (
          <View style={s.preview}>
            <Button
              title="예시 차량으로 둘러보기"
              variant="glass"
              testID="start-demo"
              onPress={() => startLocal(true)}
            />
            <Button
              title="내 차량으로 시작하기"
              variant="glass"
              testID="start-local"
              onPress={() => startLocal(false)}
            />
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#17285A' },
  scroll: { flexGrow: 1, alignItems: 'center' },
  canvas: { width: '100%', backgroundColor: '#17285A' },
  header: {
    position: 'absolute',
    left: 24,
    right: 24,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  brand: { color: '#FFFFFF', fontSize: 19, lineHeight: 25, fontWeight: '800', letterSpacing: -0.4 },
  brandCaption: { color: '#D8E4FF', fontSize: 12, lineHeight: 17 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,.24)',
    backgroundColor: 'rgba(255,255,255,.13)',
  },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#3DDC97' },
  badgeText: { color: '#EEF3FF', fontSize: 12, lineHeight: 17, fontWeight: '600' },
  event: {
    position: 'absolute',
    right: 22,
    maxWidth: '88%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    paddingRight: 16,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,.24)',
    backgroundColor: 'rgba(83,112,175,.9)',
    boxShadow: '0px 12px 28px rgba(10,20,60,.25)',
  },
  clock: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,.18)',
  },
  eventTitle: { color: '#EEF2FF', fontSize: 12, lineHeight: 18 },
  time: { color: '#FFFFFF', fontSize: 17, lineHeight: 24, fontWeight: '800' },
  accent: { color: '#AEC7FF' },
  panel: { flexGrow: 1, paddingHorizontal: 24 },
  title: { color: '#FFFFFF', fontSize: 33, lineHeight: 43, letterSpacing: -1, fontWeight: '800' },
  description: { color: '#D5DFF5', fontSize: 15, lineHeight: 24, marginTop: 14 },
  actions: { paddingTop: 24, marginTop: 'auto', gap: 10 },
  signup: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  signupPrompt: { color: '#C4D1ED', fontSize: 14 },
  signupButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 3 },
  signupLink: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  privacy: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  privacyText: { color: '#C4D1ED', fontSize: 12, lineHeight: 18 },
  preview: { margin: 24, gap: 8 },
});
