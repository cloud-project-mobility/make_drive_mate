/** One foreground route calculation per confirmed set of inputs. GPS updates never enter this clock. */
export const ROUTE_REFRESH_MS = 10_000;

export function createRoutePoller(
  load: (signal: AbortSignal) => Promise<void | number>,
  onFailure: (error: unknown, consecutiveFailures: number) => 'pause' | 'retry',
  {
    intervalMs = ROUTE_REFRESH_MS,
    minimumIntervalMs = intervalMs,
    retryMs = intervalMs,
  }: {
    intervalMs?: number;
    minimumIntervalMs?: number;
    retryMs?: number;
  } = {},
) {
  let dueAt: number | null = null;
  let earliest = 0;
  let visible = false;
  let failures = 0;
  let paused = false;
  let inFlight: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    clearTimeout(timer);
    if (!visible || paused || inFlight || dueAt === null) return;
    timer = setTimeout(() => void refresh(), Math.max(0, dueAt - Date.now()));
  }

  async function refresh() {
    if (!visible || paused || inFlight) return;
    clearTimeout(timer);
    const request = new AbortController();
    inFlight = request;
    earliest = Date.now() + minimumIntervalMs;
    dueAt = Date.now() + intervalMs;
    try {
      const nextInterval = await load(request.signal);
      if (!request.signal.aborted) {
        failures = 0;
        if (typeof nextInterval === 'number')
          dueAt = Date.now() + Math.max(minimumIntervalMs, nextInterval);
      }
    } catch (error) {
      if (!request.signal.aborted) {
        failures++;
        paused = onFailure(error, failures) === 'pause' || failures >= 2;
        dueAt = Math.max(earliest, Date.now() + retryMs);
      }
    } finally {
      if (inFlight === request) {
        inFlight = undefined;
        schedule();
      }
    }
  }

  return {
    setVisible(next: boolean) {
      visible = next;
      if (!visible) {
        clearTimeout(timer);
        if (inFlight) dueAt = earliest;
        inFlight?.abort();
        inFlight = undefined;
      } else {
        schedule();
      }
    },
    start() {
      if (dueAt === null) void refresh();
    },
    request(userInitiated = true, queueDuringCooldown = false) {
      if (!visible || inFlight || (paused && !userInitiated)) return;
      if (Date.now() < earliest) {
        if (userInitiated && queueDuringCooldown) {
          paused = false;
          failures = 0;
          dueAt = earliest;
          schedule();
        }
        return;
      }
      if (userInitiated) {
        paused = false;
        failures = 0;
      }
      void refresh();
    },
  };
}
