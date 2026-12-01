import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useBackend } from '../state/BackendProvider';
import { BackendClient } from './backend';

type Capability = 'checking' | 'enabled' | 'disabled' | 'unknown';

export const RELAY_UNAVAILABLE = '이 서버에서는 기기 간 위치 공유를 지원하지 않아요.';

export function useLocationRelayCapability() {
  const { url } = useBackend();
  const pending = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ url: string; status: Capability } | null>(null);
  const check = useCallback(() => {
    if (Platform.OS !== 'web') return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setResult({ url, status: 'checking' });
    void new BackendClient(url).health(controller.signal).then(
      (health) => {
        if (controller.signal.aborted) return;
        // Servers predating this capability expose the original relay by default.
        setResult({
          url,
          status: health.location_relay_enabled === false ? 'disabled' : 'enabled',
        });
      },
      () => {
        if (!controller.signal.aborted) setResult({ url, status: 'unknown' });
      },
    );
  }, [url]);
  useFocusEffect(
    useCallback(() => {
      check();
      return () => pending.current?.abort();
    }, [check]),
  );
  const markUnavailable = useCallback(() => setResult({ url, status: 'disabled' }), [url]);
  return {
    status: result?.url === url ? result.status : 'checking',
    retry: check,
    markUnavailable,
  };
}
