import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { haversineMeters } from '../domain/gps';
import { createRoutePoller } from '../domain/routePolling';
import type { Coordinates } from '../domain/types';
import { BackendError, backendMessage, type BackendClient, type RouteEstimate } from './backend';

type Stops = { origin: Coordinates; destination: Coordinates };
type Fix = (Coordinates & { timestamp: number }) | null;
type Reading = { origin: Coordinates; route?: RouteEstimate; error?: string };

export function useGuidanceRoute(
  client: BackendClient,
  stops: Stops,
  fix: Fix,
  visible: boolean,
  initialRoute?: RouteEstimate,
) {
  const [reading, setReading] = useState<Reading>({ origin: stops.origin, route: initialRoute });
  const latestFix = useRef(fix);
  const control = useRef<ReturnType<typeof createRoutePoller> | null>(null);
  useLayoutEffect(() => {
    latestFix.current = fix;
  }, [fix]);
  useLayoutEffect(() => {
    let last: Reading = { origin: stops.origin };
    let preview = initialRoute;
    const poller = createRoutePoller(
      async (signal) => {
        if (preview) {
          const cached = preview;
          preview = undefined;
          if (Date.parse(cached.expires_at) > Date.now()) {
            last = { origin: stops.origin, route: cached };
            setReading(last);
            return;
          }
        }
        const position = latestFix.current;
        const fresh =
          position && Math.abs(Date.now() - position.timestamp) < 30_000 ? position : null;
        if (
          last.route &&
          (last.route.source !== 'live' ||
            !fresh ||
            haversineMeters(fresh, stops.destination) <= 35)
        )
          return;
        const origin =
          last.route && fresh
            ? { latitude: fresh.latitude, longitude: fresh.longitude }
            : stops.origin;
        const next = await client.route(
          origin,
          stops.destination,
          new Date().toISOString(),
          0,
          0,
          signal,
        );
        if (signal.aborted) return;
        if (!next.geometry || next.geometry.length < 2)
          throw new BackendError('도로 경로를 받지 못했어요.', 422, 'route_unavailable');
        last = { origin, route: next };
        setReading(last);
      },
      (cause, failures) => {
        const permanent =
          cause instanceof BackendError &&
          cause.status >= 400 &&
          cause.status < 500 &&
          cause.status !== 408 &&
          cause.status !== 429;
        const paused = permanent || failures >= 2;
        const detail = last.route
          ? '마지막으로 받은 경로를 표시하고 있어요.'
          : backendMessage(cause);
        setReading({
          ...last,
          error: detail + (paused ? ' 자동 갱신을 멈췄어요.' : ' 잠시 후 다시 조회해요.'),
        });
        return paused ? 'pause' : 'retry';
      },
      { intervalMs: 120_000, minimumIntervalMs: 30_000, retryMs: 30_000 },
    );
    control.current = poller;
    return () => {
      poller.setVisible(false);
      control.current = null;
    };
  }, [client, stops, initialRoute]);
  useLayoutEffect(() => {
    const poller = control.current;
    poller?.setVisible(visible);
    // Arm once on mount; resuming a hidden screen respects the existing due time.
    if (visible) poller?.start();
    return () => poller?.setVisible(false);
  }, [visible, client, stops, initialRoute]);
  const refresh = useCallback(
    (userInitiated: boolean) => control.current?.request(userInitiated, userInitiated),
    [],
  );
  return { reading, refresh };
}
