// A deadline for SDK requests.
//
// In the browser a request can stay unanswered for good: the SDK's own timeout
// does not end it. One such request would stall a load, and every later poll
// with it, since polls run one at a time. So an unanswered read is given up
// and asked again, which normally reaches the network on a fresh attempt.
// Only reads go through here; asking twice is harmless.

export const REQUEST_DEADLINE_MS = 10_000;
export const REQUEST_ATTEMPTS = 3;

const UNANSWERED = Symbol('unanswered');

/** Run a read, asking again when it does not settle. Its errors pass through:
 *  the SDK already retries those. */
export async function withDeadline<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof UNANSWERED>((resolve) => {
      timer = setTimeout(() => resolve(UNANSWERED), REQUEST_DEADLINE_MS);
    });
    try {
      const result = await Promise.race([request(), deadline]);
      if (result !== UNANSWERED) return result;
    } finally {
      clearTimeout(timer);
    }
    console.warn(`Dash Platform did not answer a request (attempt ${attempt} of ${REQUEST_ATTEMPTS})`);
  }
  throw new Error('Dash Platform did not answer in time');
}
