import { Redirect } from 'expo-router';
import { useWorkspaceAccess } from '../state/useWorkspaceAccess';
export default function Index() {
  const { canOpenGarage } = useWorkspaceAccess();
  return <Redirect href={canOpenGarage ? '/(tabs)' : '/welcome'} />;
}
