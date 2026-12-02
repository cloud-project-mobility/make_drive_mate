import { Text } from 'react-native';
import { router } from 'expo-router';
import { Button, Notice, Screen, shared } from '../components/ui';
import { useBackend } from '../state/BackendProvider';
import { useApp } from '../state/AppProvider';

export default function GoogleReturnScreen() {
  const { session, googleSigningIn, googleLoginNotice, cancelGoogleLogin } = useBackend();
  const { getCurrentState, dispatch } = useApp();
  function returnToApp() {
    if (session && !getCurrentState().onboarded) {
      const result = dispatch({ type: 'COMPLETE_ONBOARDING', demo: false });
      if (!result.ok) return;
    }
    router.replace(getCurrentState().onboarded ? '/(tabs)' : '/welcome');
  }
  return (
    <Screen title="Google 로그인">
      <Notice
        title={
          googleSigningIn
            ? '로그인 결과를 확인하고 있어요.'
            : session
              ? 'Google 로그인을 완료했어요.'
              : '로그인을 시작한 앱으로 돌아가 주세요.'
        }
      />
      <Text style={shared.muted}>
        {googleLoginNotice || '앱을 종료했거나 로그인 요청이 만료된 경우 다시 시작해 주세요.'}
      </Text>
      {googleSigningIn ? (
        <Button title="Google 로그인 취소" variant="secondary" onPress={cancelGoogleLogin} />
      ) : (
        <Button title="앱으로 돌아가기" onPress={returnToApp} />
      )}
    </Screen>
  );
}
