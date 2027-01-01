// Visibility-aware polling with backoff. One poll runs at a time.
//
// Hiding the page or switching polling off also cancels the poll in flight: it
// may still be waiting for its turn, with everything left to read.
//
// Coming back to the page after more than one interval polls at once, even in
// the middle of a backoff: somebody is looking again. Only polls made here are
// counted; the initial load and manual refreshes neither start nor end a
// backoff.
//
// While an event stream is live it says when to read, and the timer only checks
// on it: a node can leave a change out, and a lease runs out without one.

export const POLL_INTERVAL_MS = 30_000;
/** Between polls while a stream is live. */
export const LIVE_INTERVAL_MS = 120_000;
/** Least time between polls a stream asks for. Busy testers write every few
 *  seconds, often from the address, and so the gateway limit, of this page. */
export const READ_GAP_MS = 10_000;
/** Polls in a row that may be behind the change they were made for. */
export const READ_ATTEMPTS = 3;
export const BACKOFF_MS = [60_000, 120_000, 300_000];

export interface PollerOptions {
  /** Rejects when the poll did not fully succeed. `cancelled` aborts once the
   *  poll is no longer wanted; a poll ended by it resolves to 'skipped'. */
  poll: (cancelled: AbortSignal) => Promise<void | 'skipped'>;
  isVisible: () => boolean;
  /** Block time everything shown has been read up to. */
  readThrough?: () => number;
  now?: () => number;
}

export interface Poller {
  /** Turn polling on or off. */
  setEnabled: (enabled: boolean) => void;
  /** Call whenever the page is shown or hidden. */
  visibilityChanged: () => void;
  /** Whether a stream is live. Polls at once when it becomes so, for what was
   *  written before it began, and when it ends, if the data is old. */
  setLive: (live: boolean) => void;
  /** Poll now, unless what was written at this block time has been read. */
  readSoon: (blockTimeMs: number) => void;
  dispose: () => void;
}

export function createPoller({
  poll,
  isVisible,
  readThrough = () => Infinity,
  now = Date.now,
}: PollerOptions): Poller {
  let enabled = false;
  let running = false;
  let disposed = false;
  let live = false;
  /** A poll is wanted that starts from now on. */
  let asked = false;
  /** Block time of a change not read yet, and how many polls may still try. */
  let target = 0;
  let attempts = 0;
  let failures = 0;
  // The data is fresh when the poller is created: a load has just started.
  let lastPollAt = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Cancels the poll in flight. */
  let current: AbortController | undefined;

  const delay = () => {
    if (failures > 0) return BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1];
    return live ? LIVE_INTERVAL_MS : POLL_INTERVAL_MS;
  };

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

  /** Poll as soon as the gap to the last one allows. After a failure wait
   *  longer, but not the whole backoff: the stream shows the network answers. */
  function hurry() {
    const gap = failures === 0 ? READ_GAP_MS : POLL_INTERVAL_MS;
    schedule(lastPollAt + gap - now());
  }

  /** Whether the change a poll was made for is still to be read, because the
   *  poll failed or a node that is behind answered it, and worth another try. */
  function unread() {
    if (target > 0 && (readThrough() >= target || --attempts <= 0)) target = 0;
    return target > 0;
  }

  /** Time left until the next poll, when coming back from hidden or off. */
  function resume() {
    const age = now() - lastPollAt;
    schedule(age > POLL_INTERVAL_MS ? 0 : delay() - age);
  }

  async function run() {
    timer = undefined;
    running = true;
    asked = false;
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
      else if (unread() || asked) hurry();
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
    setLive(next) {
      if (next === live) return;
      live = next;
      if (live) {
        asked = true;
        hurry();
      } else {
        // Without a stream the timer alone decides.
        asked = false;
        target = 0;
        resume();
      }
    },
    readSoon(blockTimeMs) {
      if (blockTimeMs <= readThrough()) return;
      target = Math.max(target, blockTimeMs);
      attempts = READ_ATTEMPTS;
      hurry();
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
