import type { BackendClient, CalendarEvent, ProviderSource } from './backend';
import { createId } from '../domain/helpers';

// Keep event locations out of URLs, browser history and persisted garage state.
const pending = new WeakMap<
  BackendClient,
  { key: string; account: string; location: string; drive: boolean; title?: string }
>();
export function rememberCalendarDestination(
  client: BackendClient,
  account: string,
  location: string,
  drive = false,
  title?: string,
) {
  const key = createId('event');
  pending.set(client, { key, account, location: location.trim().slice(0, 160), drive, title });
  return key;
}
export function calendarDestination(client: BackendClient, account?: string, key?: string) {
  const entry = pending.get(client);
  return entry && entry.account === account && entry.key === key ? entry.location : '';
}

export function calendarDrive(client: BackendClient, account?: string, key?: string) {
  const entry = pending.get(client);
  return entry && entry.account === account && entry.key === key && entry.drive ? entry : undefined;
}

const planningEvents = new WeakMap<
  BackendClient,
  { key: string; account: string; event: CalendarEvent; source: ProviderSource }
>();
export function rememberPlanningEvent(
  client: BackendClient,
  account: string,
  event: CalendarEvent,
  source: ProviderSource,
) {
  const key = createId('planning');
  planningEvents.set(client, { key, account, event, source });
  return key;
}
export function planningEvent(client: BackendClient, account?: string, key?: string) {
  const saved = planningEvents.get(client);
  return saved && saved.key === key && saved.account === account ? saved : undefined;
}

// Only a deliberate in-app action can request automatic GPS recording for a saved plan.
const driveIntents = new WeakMap<BackendClient, { key: string; planId: string }>();
export function drivePlanPath(client: BackendClient, planId: string) {
  const key = createId('drive');
  driveIntents.set(client, { key, planId });
  return { pathname: '/route' as const, params: { id: planId, drive: key } };
}
export function hasDriveIntent(client: BackendClient, planId?: string, key?: string) {
  const intent = driveIntents.get(client);
  return !!intent && intent.key === key && intent.planId === planId;
}
