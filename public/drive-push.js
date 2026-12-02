/* Background delivery and explicit notification taps. No page or foreground timer is required. */
const cacheName = 'drivemate-drive-reminders-v1';
const marker = (token) => new URL('/__drive_push/armed/' + token, self.location.origin).href;
const pending = (account) =>
  new URL('/__drive_push/action/' + encodeURIComponent(account), self.location.origin).href;
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      if (!event.data) return;
      const data = event.data.json();
      if (typeof data.token !== 'string' || !/^[a-f0-9-]{36}$/.test(data.token)) return;
      const cache = await caches.open(cacheName);
      const receipt = await cache.match(marker(data.token));
      if (!receipt) return;
      const armed = await receipt.json();
      if (
        armed.account !== data.account ||
        armed.id !== data.id ||
        (armed.time !== data.time && !(armed.adaptive && data.kind === 'plan' && data.time < armed.time)) ||
        !Number.isFinite(data.time) ||
        data.time + 15000 < Date.now()
      )
        return;
      const minutes = Math.max(0, Math.min(10, Math.ceil((data.time - Date.now()) / 60000)));
      const when = data.kind === 'calendar' ? '일정 시작' : '출발';
      const title = data.title + ' · ' + when + (minutes ? ' ' + minutes + '분 전' : ' 시간');
      const options = { body: data.location + ' · 누르면 DriveMate 내비를 열어요.', tag: 'drivemate-' + data.token, data };
      try {
        await self.registration.showNotification(title, {...options, actions: [{ action: 'drive', title: '주행' }]});
      } catch (error) {
        if (error.name !== 'TypeError' && error.name !== 'NotSupportedError') throw error;
        await self.registration.showNotification(title, options);
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data;
  event.notification.close();
  if ((event.action && event.action !== 'drive') || !data?.token) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      if (!(await cache.match(marker(data.token))) || data.time + 3600000 < Date.now()) return;
      // Only this explicit OS click creates a drive action. No private destination in a URL.
      await cache.put(
        pending(data.account),
        new Response(JSON.stringify({ ...data, clickedAt: Date.now() })),
      );
      await cache.delete(marker(data.token));
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const app = windows.find(
        (w) => new URL(w.url).origin === self.location.origin && w.frameType === 'top-level',
      );
      if (app) {
        try {
          await app.focus();
          app.postMessage({ type: 'drivemate-drive-action' });
          return;
        } catch {
          /* Window closed since matchAll. */
        }
      }
      await self.clients.openWindow('/');
    })(),
  );
});
