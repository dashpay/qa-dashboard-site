import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchChainStale } from './chainStale';

const NOON = Date.UTC(2026, 11, 24, 12);
const MIN = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
});
afterEach(() => vi.useRealTimers());

function watch(chainNow: number | undefined) {
  const page = new EventTarget();
  const seen: boolean[] = [];
  const stop = watchChainStale(chainNow, (stale) => seen.push(stale), page);
  return { page, stop, latest: () => seen.at(-1) };
}

describe('watchChainStale', () => {
  it('turns stale ten minutes after the block, with no further read', async () => {
    const { latest, stop } = watch(NOON);
    expect(latest()).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(latest()).toBe(false);
    await vi.advanceTimersByTimeAsync(1 * MIN);
    expect(latest()).toBe(true);
    stop();
  });

  it('is fresh again for a newer proof, and drops the old timer', async () => {
    const first = watch(NOON);
    await vi.advanceTimersByTimeAsync(11 * MIN);
    first.stop();
    const second = watch(Date.now());
    expect(second.latest()).toBe(false);
    second.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechecks when the page is shown again after its timer was starved', () => {
    const { page, latest, stop } = watch(NOON);
    vi.setSystemTime(NOON + 11 * MIN);
    page.dispatchEvent(new Event('visibilitychange'));
    expect(latest()).toBe(true);
    stop();
  });

  it('is immediately stale for an old proof, and never without one', () => {
    expect(watch(NOON - 11 * MIN).latest()).toBe(true);
    expect(watch(undefined).latest()).toBe(false);
  });
});
