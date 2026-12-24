// Visibility-aware polling with backoff. One poll runs at a time.
//
// Hiding the page or switching polling off also cancels the poll in flight: it
// may still be waiting for its turn, with everything left to read.
//
// Coming back to the page after more than one interval polls at once, even in
// the middle of a backoff: somebody is looking again. Only polls made here are
// counted; the initial load and manual refreshes neither start nor end a
// backoff.

export const POLL_INTERVAL_MS = 30_000;
export const BACKOFF_MS = [60_000, 120_000, 300_000];

export interface PollerOptions {
  /** Rejects when the poll did not fully succeed. `cancelled` aborts once the
   *  poll is no longer wanted; a poll ended by it resolves to 'skipped'. */
  poll: (cancelled: AbortSignal) => Promise<void | 'skipped'>;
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
  /** Cancels the poll in flight. */
  let current: AbortController | undefined;

  const delay = () =>
    failures === 0 ? POLL_INTERVAL_MS : BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1];

  function cancel() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  /** Nothing more is wanted: neither the next poll nor the running one. */
  function stop() {
    cancel();
    current?.abort();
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
    const controller = (current = new AbortController());
    let skipped = false;
    try {
      skipped = (await poll(controller.signal)) === 'skipped';
      if (!skipped) failures = 0;
    } catch {
      failures += 1;
    } finally {
      running = false;
      // Nothing was read, so the data is as old as it was.
      if (!skipped) lastPollAt = now();
      // What cancelled a poll may be undone by the time it ends: carry on from
      // the age of the data, which polls at once when it is old.
      if (skipped && controller.signal.aborted) resume();
      else schedule(delay());
    }
  }

  return {
    setEnabled(next) {
      if (next === enabled) return;
      enabled = next;
      if (enabled) resume();
      else stop();
    },
    visibilityChanged() {
      if (isVisible()) resume();
      else stop();
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
