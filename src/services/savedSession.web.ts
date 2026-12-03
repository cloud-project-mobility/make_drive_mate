import { SessionPersistence } from './sessionPersistence';

const key = 'drivemate.session-state.v1';
export const savedSession = new SessionPersistence(
  'web',
  {
    read: async () => localStorage.getItem(key),
    write: async (value) => {
      localStorage.setItem(key, value);
    },
  },
  (url) =>
    typeof window !== 'undefined' && window.isSecureContext && url === window.location.origin,
);
