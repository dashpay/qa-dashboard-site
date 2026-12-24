// When displayed chain data has grown old. Leases are judged by block time
// alone; this is only the warning that the block shown is no longer recent.

import { STALE_CHAIN_MS } from './sessions';

/**
 * Report whether the block at `chainNow` is over ten minutes behind the device
 * clock, now and whenever that changes. Time passing is enough: it does not
 * depend on another read succeeding. Returns the cleanup.
 */
export function watchChainStale(
  chainNow: number | undefined,
  onChange: (stale: boolean) => void,
  page: EventTarget,
): () => void {
  if (chainNow === undefined) {
    onChange(false);
    return () => {};
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    clearTimeout(timer);
    const left = chainNow + STALE_CHAIN_MS - Date.now();
    onChange(left < 0);
    if (left >= 0) timer = setTimeout(check, left + 1);
  };
  // A hidden page's timers may be late, so look again when it is shown.
  page.addEventListener('visibilitychange', check);
  check();
  return () => {
    clearTimeout(timer);
    page.removeEventListener('visibilitychange', check);
  };
}
