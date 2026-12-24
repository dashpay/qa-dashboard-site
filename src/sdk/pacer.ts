// A shared budget for gateway requests.
//
// The gateway allows 150 requests a minute from one address. Reads are admitted
// well below that in any rolling minute, leaving room for the retries the SDK
// makes on its own. Excess work waits its turn; nothing is dropped.

export const REQUEST_BUDGET = 100;
export const BUDGET_WINDOW_MS = 60_000;

export interface Pacer {
  /** Resolves when a request may leave; rejects, and frees the place, on abort. */
  admit: (signal?: AbortSignal) => Promise<void>;
}

export function createPacer({
  limit = REQUEST_BUDGET,
  windowMs = BUDGET_WINDOW_MS,
  now = () => Date.now(),
} = {}): Pacer {
  /** Times of the admissions still inside the window, oldest first. */
  const admitted: number[] = [];
  const waiting: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  function pump() {
    clearTimeout(timer);
    timer = undefined;
    const time = now();
    while (admitted.length > 0 && time - admitted[0] >= windowMs) admitted.shift();
    while (waiting.length > 0 && admitted.length < limit) {
      admitted.push(time);
      waiting.shift()!();
    }
    if (waiting.length > 0) timer = setTimeout(pump, admitted[0] + windowMs - time);
  }

  return {
    admit(signal) {
      return new Promise<void>((resolve, reject) => {
        signal?.throwIfAborted();
        const onAbort = () => {
          waiting.splice(waiting.indexOf(go), 1);
          if (waiting.length === 0) {
            clearTimeout(timer);
            timer = undefined;
          }
          reject(signal!.reason);
        };
        const go = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        waiting.push(go);
        pump();
      });
    },
  };
}

/** The one budget of this page: it counts per address, whoever is asking. */
export const gatewayPacer: Pacer = createPacer();
