// How the dashboard sends a read: within the request budget, with a deadline,
// and only while somebody still wants the answer.
//
// In the browser a request can stay unanswered for good: the SDK's own timeout
// does not end it. One such request would stall a load, and every later poll
// with it, since polls run one at a time. So an unanswered read is given up
// and asked again, which normally reaches the network on a fresh attempt.
// Only reads go through here; asking twice is harmless.

import { gatewayPacer, type Pacer } from './pacer';

export const REQUEST_DEADLINE_MS = 10_000;
export const REQUEST_ATTEMPTS = 3;

export interface ReadOptions {
  /** Aborting it ends the read: no further attempt, page or timer. */
  signal?: AbortSignal;
  pacer?: Pacer;
}

const UNANSWERED = Symbol('unanswered');

/** Run a read, asking again when it does not settle. Its errors pass through:
 *  the SDK already retries those. */
export async function withDeadline<T>(
  request: () => Promise<T>,
  { signal, pacer = gatewayPacer }: ReadOptions = {},
): Promise<T> {
  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt++) {
    // Time spent waiting for a place in the budget is not the network's.
    await pacer.admit(signal);
    signal?.throwIfAborted();
    const result = await attemptOnce(request, signal);
    if (result !== UNANSWERED) return result;
    console.warn(`Dash Platform did not answer a request (attempt ${attempt} of ${REQUEST_ATTEMPTS})`);
  }
  throw new Error('Dash Platform did not answer in time');
}

/** The answer, or UNANSWERED at the deadline. The SDK cannot cancel a read it
 *  has sent, so a late or unwanted answer is simply ignored. */
function attemptOnce<T>(
  request: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | typeof UNANSWERED> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => settle(() => resolve(UNANSWERED)), REQUEST_DEADLINE_MS);
    const onAbort = () => settle(() => reject(signal!.reason));
    const settle = (outcome: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      outcome();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    request().then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
  });
}
