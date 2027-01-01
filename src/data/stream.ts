// Keeps one event stream open while it is wanted, and says whether it can be
// relied on. Polling carries on whenever it cannot.
//
// The SDK reconnects a broken stream by itself. What is left to do here is to
// open it again when the SDK gives up, from the block after the last one fully
// delivered. An old block may not be readable any more: nodes drop it, or the
// key that signed it is gone. Then the stream starts from the current block,
// and the read made whenever a stream goes live covers what lies between.

import { toError } from '../sdk/errors';
import type { QaEvent, QaEvents } from '../sdk/events';

/** Wait before opening again after failures in a row. */
export const REOPEN_MS = [30_000, 60_000, 120_000, 300_000];
/** Wait before asking again a network whose nodes have no stream yet. */
export const UNSUPPORTED_RETRY_MS = 10 * 60_000;
/** A stream that has not begun after this long is given up. */
export const OPEN_DEADLINE_MS = 60_000;
/** How long the SDK may try to mend a stream before it is started afresh. */
export const INTERRUPTED_GRACE_MS = 30_000;

export type StreamState =
  /** Not wanted: switched off, or the page is hidden. */
  | { mode: 'off' }
  | { mode: 'connecting' }
  | { mode: 'live' }
  | { mode: 'interrupted' }
  /** The network runs a Platform version without the stream. */
  | { mode: 'unsupported' }
  | { mode: 'failed'; reason: string };

export interface StreamOptions {
  /** Open at a block height, or at the current block. */
  open: (from: bigint | undefined, signal: AbortSignal) => Promise<QaEvents>;
  /** Something watched changed. */
  onMatch: (match: Extract<QaEvent, { type: 'stateTransition' }>) => void;
  onState: (state: StreamState) => void;
  isVisible: () => boolean;
}

export interface Stream {
  setEnabled: (enabled: boolean) => void;
  /** Call whenever the page is shown or hidden. */
  visibilityChanged: () => void;
  dispose: () => void;
}

/** Resolves after `ms`, or at once when aborted. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

const isUnsupported = (thrown: unknown) => {
  const { name, isRetriable } = (thrown ?? {}) as { name?: unknown; isRetriable?: unknown };
  // Retriable means the SDK could not learn the network's version.
  return name === 'ProtocolVersionNotActive' && isRetriable !== true;
};

export function createStream({ open, onMatch, onState, isVisible }: StreamOptions): Stream {
  let enabled = false;
  /** Ends the stream that is wanted now. */
  let current: AbortController | undefined;
  /** The block to go on from: the one after the last checkpoint. */
  let resumeFrom: bigint | undefined;
  let failures = 0;

  /** Follow one stream to its end. Resolves to the wait before the next. */
  async function follow(signal: AbortSignal): Promise<number> {
    const from = resumeFrom;
    let events: QaEvents | undefined;
    let interrupted = false;
    let gaveUp: string | undefined;
    let limit: ReturnType<typeof setTimeout> | undefined;

    const close = () => events?.close();
    const giveUpAfter = (ms: number, reason: string) => {
      clearTimeout(limit);
      limit = setTimeout(() => {
        gaveUp = reason;
        close();
      }, ms);
    };
    let isLive = false;
    const live = () => {
      if (isLive) return;
      isLive = true;
      clearTimeout(limit);
      interrupted = false;
      failures = 0;
      onState({ mode: 'live' });
    };
    const advanced = () =>
      resumeFrom !== undefined && (from === undefined || resumeFrom > from);

    let error: unknown;
    signal.addEventListener('abort', close, { once: true });
    try {
      events = await open(from, signal);
      if (signal.aborted) close();
      giveUpAfter(OPEN_DEADLINE_MS, 'No answer');
      for await (const event of events) {
        if (signal.aborted) break;
        if (event.type === 'interrupted') {
          interrupted = true;
          isLive = false;
          onState({ mode: 'interrupted' });
          // Stuck where it was asked to go on from: waiting would not help.
          const stuck = from !== undefined && !advanced();
          giveUpAfter(stuck ? 0 : INTERRUPTED_GRACE_MS, 'Interrupted');
          continue;
        }
        if (event.type === 'checkpoint') resumeFrom = event.blockHeight + 1n;
        if (event.type === 'resumed' || !interrupted) live();
        if (event.type === 'stateTransition') onMatch(event);
      }
    } catch (thrown) {
      error = thrown;
    } finally {
      clearTimeout(limit);
      signal.removeEventListener('abort', close);
    }
    if (signal.aborted) return 0;

    if (isUnsupported(error)) {
      onState({ mode: 'unsupported' });
      return UNSUPPORTED_RETRY_MS;
    }
    if (!interrupted) {
      onState({ mode: 'failed', reason: gaveUp ?? (error ? toError(error).message : 'Ended') });
    }
    // Going on from this block did not work: start from the current one. At once
    // after an old block or a long wait, and like any failure otherwise.
    if (interrupted || !advanced()) {
      resumeFrom = undefined;
      if (from !== undefined || (interrupted && gaveUp)) return 0;
    }
    return REOPEN_MS[Math.min(failures++, REOPEN_MS.length - 1)];
  }

  async function run(signal: AbortSignal) {
    while (!signal.aborted) await pause(await follow(signal), signal);
  }

  function update() {
    const wanted = enabled && isVisible();
    if (wanted === (current !== undefined)) return;
    if (wanted) {
      current = new AbortController();
      onState({ mode: 'connecting' });
      void run(current.signal);
    } else {
      current!.abort();
      current = undefined;
      onState({ mode: 'off' });
    }
  }

  return {
    setEnabled(next) {
      enabled = next;
      update();
    },
    visibilityChanged: update,
    dispose() {
      enabled = false;
      update();
    },
  };
}
