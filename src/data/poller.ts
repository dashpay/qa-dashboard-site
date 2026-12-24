// Visibility-aware polling with backoff. One poll runs at a time.

export const POLL_INTERVAL_MS = 30_000;
export const BACKOFF_MS = [60_000, 120_000, 300_000];

export interface PollerOptions {
  /** Rejects when the poll did not fully succeed. */
  poll: () => Promise<void>;
  isVisible: () => boolean;
  now?: () => number;
}

export interface Poller {
  /** Turn polling on or off. */
  setEnabled: (enabled: boolean) => void;
  /** Call whenever the page is shown or hidden. */
  visibilityChanged: () => void;
  dispose: () => void;
}

export function createPoller({ poll, isVisible, now = Date.now }: PollerOptions): Poller {
  let enabled = false;
  let running = false;
  let disposed = false;
  let failures = 0;
  // The data is fresh when the poller is created: a load has just started.
  let lastPollAt = now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const delay = () =>
    failures === 0 ? POLL_INTERVAL_MS : BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1];

  function cancel() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function schedule(wait: number) {
    cancel();
    if (!enabled || disposed || running || !isVisible()) return;
    timer = setTimeout(run, Math.max(0, wait));
  }

  /** Time left until the next poll, when coming back from hidden or off. */
  function resume() {
    const age = now() - lastPollAt;
    schedule(age > POLL_INTERVAL_MS ? 0 : delay() - age);
  }

  async function run() {
    timer = undefined;
    running = true;
    try {
      await poll();
      failures = 0;
    } catch {
      failures += 1;
    } finally {
      running = false;
      lastPollAt = now();
      schedule(delay());
    }
  }

  return {
    setEnabled(next) {
      if (next === enabled) return;
      enabled = next;
      if (enabled) resume();
      else cancel();
    },
    visibilityChanged() {
      if (isVisible()) resume();
      else cancel();
    },
    dispose() {
      disposed = true;
      cancel();
    },
  };
}
