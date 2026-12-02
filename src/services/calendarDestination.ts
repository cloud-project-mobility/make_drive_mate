import type { BackendClient } from './backend';
import { createId } from '../domain/helpers';

// Keep event locations out of URLs, browser history and persisted garage state.
const pending = new WeakMap<BackendClient, { key: string; account: string; location: string }>();
export function rememberCalendarDestination(
  client: BackendClient,
  account: string,
  location: string,
) {
  const key = createId('event');
  pending.set(client, { key, account, location: location.trim().slice(0, 160) });
  return key;
}
export function calendarDestination(client: BackendClient, account?: string, key?: string) {
  const entry = pending.get(client);
  return entry && entry.account === account && entry.key === key ? entry.location : '';
}
