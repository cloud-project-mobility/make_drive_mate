import { Platform } from 'react-native';
import { useApp } from './AppProvider';
import { useBackend } from './BackendProvider';

// The offline sample garage is available in the local web development environment.
export function useWorkspaceAccess() {
  const { state } = useApp();
  const { session } = useBackend();
  const localPreview =
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  return { localPreview, canOpenGarage: state.onboarded && (Boolean(session) || localPreview) };
}
