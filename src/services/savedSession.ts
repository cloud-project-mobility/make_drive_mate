import * as SecureStore from 'expo-secure-store';
import { SessionPersistence } from './sessionPersistence';

const key = 'drivemate.session.v1';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export const savedSession = new SessionPersistence(
  'native',
  {
    read: () => SecureStore.getItemAsync(key, options),
    write: (value) => SecureStore.setItemAsync(key, value, options),
  },
  () => true,
);
