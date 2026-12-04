import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('the same-origin preview preserves reminder cookies and the live WebSocket handshake', async ({
  page,
  request,
  context,
}) => {
  test.skip(
    process.env.DRIVEMATE_WEB_STATIC !== '1' || !process.env.DRIVEMATE_BACKEND_URL,
    'Requires the integrated static preview.',
  );
  await page.goto('/');
  const registered = await request.post('/api/v1/auth/register', {
    data: { email: randomUUID() + '@example.test', password: randomUUID() },
  });
  expect(registered.status()).toBe(201);
  const { access_token: token } = await registered.json();
  const result = await page.evaluate(async (token: string) => {
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const ticket = await fetch('/api/v1/location/ticket', { method: 'POST', headers }).then((r) =>
      r.json(),
    );
    const protocol = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket('ws://' + location.host + '/api/v1/location/stream', [
        'drivemate.location.v1',
        'ticket.' + ticket.ticket,
      ]);
      socket.onerror = () => reject(Error('Location handshake failed'));
      socket.onmessage = (event) => {
        resolve(JSON.parse(event.data).type);
        socket.close();
      };
    });
    const key = await fetch('/api/v1/web-push/key', { headers }).then((r) => r.json());
    const device = crypto.randomUUID();
    const receipt = crypto.randomUUID();
    const scheduled = await fetch('/api/v1/web-push/schedule', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        token: receipt,
        device,
        id: 'plan',
        kind: 'plan',
        title: 'test',
        location: 'test',
        time: Date.now() + 3_600_000,
        endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/example',
        p256dh: key.publicKey,
        auth: 'AAAAAAAAAAAAAAAAAAAAAA',
      }),
    });
    const cancelled = await fetch('/api/v1/web-push/cancel', {
      method: 'POST',
      headers,
      body: JSON.stringify({ device }),
    });
    return [protocol, scheduled.status, cancelled.status];
  }, token);
  expect(result).toEqual(['ready', 200, 200]);
  const binding = (await context.cookies()).find(
    (cookie) => cookie.name === 'drivemate_push_session',
  );
  expect(binding?.httpOnly).toBe(true);
  expect(binding?.path).toBe('/api/v1/web-push/resume');
});
