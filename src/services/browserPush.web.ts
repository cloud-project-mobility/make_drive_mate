import type { BackendClient, BackendSession } from './backend';
import type { DriveReminder } from '../domain/driveReminder';
import type { ReminderAction } from './notifications';

const cacheName = 'drivemate-drive-reminders-v1';
const marker = (token: string) => '/__drive_push/armed/' + token;
const pending = (account: string) => '/__drive_push/action/' + encodeURIComponent(account);
let binding: { client: BackendClient; account: string } | null = null;
export function bindWebReminders(client: BackendClient, account: string) {
  binding = { client, account };
}
export function supportsPush() {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    'caches' in window
  );
}
function device() {
  const storage = 'drivemate:push-device';
  let id = localStorage.getItem(storage);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(storage, id);
  }
  return id;
}
type Armed = { token: string; account: string; id: string; time: number };
async function armed(account: string) {
  if (!('caches' in window)) return [];
  const cache = await caches.open(cacheName);
  const entries: Armed[] = [];
  for (const key of await cache.keys()) {
    if (!new URL(key.url).pathname.startsWith('/__drive_push/armed/')) continue;
    const response = await cache.match(key);
    if (!response) continue;
    const row: Armed = await response.json();
    if (row.time + 3600000 < Date.now()) await cache.delete(key);
    else if (account === row.account) entries.push(row);
  }
  return entries;
}
export async function scheduledPush() {
  return binding ? (await armed(binding.account)).filter((row) => row.time > Date.now()) : [];
}
export async function reservePush(r: DriveReminder) {
  const ctx = binding;
  if (!ctx || !r.account || ctx.account !== r.account)
    throw new Error('현재 계정에서 다시 시도해 주세요.');
  const { publicKey } = await ctx.client.request<{ publicKey: string }>('/web-push/key');
  await navigator.serviceWorker.register('/drive-push.js', { scope: '/' });
  const registration = await navigator.serviceWorker.ready;
  let sub = await registration.pushManager.getSubscription();
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (ch) =>
    ch.charCodeAt(0),
  );
  if (
    sub?.options.applicationServerKey &&
    !key.every((v, i) => new Uint8Array(sub!.options.applicationServerKey!)[i] === v)
  ) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  const keys = sub.toJSON().keys;
  if (!keys?.p256dh || !keys?.auth || binding !== ctx)
    throw new Error('웹 푸시 구독을 확인해 주세요.');
  const cache = await caches.open(cacheName);
  const previous = (await armed(ctx.account)).filter((x) => x.id === r.id);
  const token = crypto.randomUUID();
  await cache.put(
    marker(token),
    new Response(
      JSON.stringify({ token, id: r.id, account: r.account, time: r.time, adaptive: !!r.route }),
    ),
  );
  try {
    await ctx.client.request('/web-push/schedule', {
      method: 'POST',
      credentials: 'same-origin',
      body: {
        token,
        device: device(),
        id: r.id,
        kind: r.kind,
        title: r.title.replace(/\s+/g, ' ').trim().slice(0, 200),
        location: r.location.replace(/\s+/g, ' ').trim().slice(0, 160),
        time: r.time,
        ...(r.route ? { route: r.route } : {}),
        endpoint: sub.endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
      },
    });
  } catch (error) {
    await cache.delete(marker(token));
    throw error;
  }
  for (const old of previous) await cache.delete(marker(old.token));
}
export async function cancelPush(id?: string) {
  const ctx = binding;
  if (!ctx || !('caches' in window)) return;
  const cache = await caches.open(cacheName);
  const rows = (await armed(ctx.account)).filter((row) => !id || row.id === id);
  if (rows.length) {
    await ctx.client.request('/web-push/cancel', {
      method: 'POST',
      body: { device: device(), id: id ?? null },
    });
    for (const row of rows) await cache.delete(marker(row.token));
    const registration = await navigator.serviceWorker?.getRegistration('/');
    for (const row of rows)
      for (const item of (await registration?.getNotifications({
        tag: 'drivemate-' + row.token,
      })) ?? [])
        item.close();
  }
  const key = pending(ctx.account);
  const action = await cache.match(key);
  if (action && (!id || (await action.json()).id === id)) await cache.delete(key);
}

export async function forgetWebReminders(account: string) {
  if (!('caches' in window)) return;
  const cache = await caches.open(cacheName);
  for (const row of await armed(account)) await cache.delete(marker(row.token));
  await cache.delete(pending(account));
  const registration = await navigator.serviceWorker?.getRegistration('/');
  for (const n of (await registration?.getNotifications()) ?? [])
    if (n.data?.account === account) n.close();
  if (binding?.account === account) binding = null;
}

export async function resumeWebPushSession(client: BackendClient): Promise<BackendSession | null> {
  if (!window.isSecureContext || !('caches' in window) || client.url !== window.location.origin)
    return null;
  const cache = await caches.open(cacheName);
  const items = [];
  for (const key of await cache.keys()) {
    if (!new URL(key.url).pathname.startsWith('/__drive_push/action/')) continue;
    const saved = await cache.match(key);
    if (saved) items.push(await saved.json());
  }
  const action = items
    .filter((r) => r.time + 3600000 > Date.now())
    .sort((a, b) => b.clickedAt - a.clickedAt)[0];
  if (!action) return null;
  const session = await client.request<BackendSession>('/web-push/resume', {
    method: 'POST',
    credentials: 'same-origin',
    body: { token: action.token, account: action.account },
  });
  return session?.user?.id === action.account &&
    session.access_token &&
    Date.parse(session.expires_at) > Date.now()
    ? session
    : null;
}

export async function readPushAction(): Promise<ReminderAction | null> {
  const account = binding?.account;
  if (!account || !('caches' in window)) return null;
  const cache = await caches.open(cacheName);
  const saved = await cache.match(pending(account));
  if (!saved) return null;
  const r = await saved.json();
  if (r.account !== account || r.time + 3600000 < Date.now()) {
    await cache.delete(pending(account));
    return null;
  }
  return {
    id: r.id,
    account,
    title: r.title,
    location: r.kind === 'calendar' ? r.location : undefined,
    token: r.token,
  };
}
export async function clearPushAction(token: string) {
  const account = binding?.account;
  if (!account || !('caches' in window)) return;
  const cache = await caches.open(cacheName);
  const key = pending(account);
  const saved = await cache.match(key);
  if (saved && (await saved.json()).token === token) await cache.delete(key);
}
