import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busiestWindow } from '../test/fakeChain';
import { BUDGET_WINDOW_MS, createPacer, REQUEST_BUDGET } from './pacer';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createPacer', () => {
  it('leaves headroom under the gateway limit of 150 a minute', () => {
    expect(REQUEST_BUDGET).toBeLessThanOrEqual(100);
    expect(BUDGET_WINDOW_MS).toBe(60_000);
  });

  it('admits a burst up to the budget at once and paces the rest, losing none', async () => {
    const pacer = createPacer();
    const times: number[] = [];
    const all = Promise.all(
      Array.from({ length: 250 }, () => pacer.admit().then(() => times.push(Date.now()))),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(times).toHaveLength(100);
    await vi.advanceTimersByTimeAsync(2 * BUDGET_WINDOW_MS);
    await all;
    expect(times).toHaveLength(250);
    expect(busiestWindow(times, BUDGET_WINDOW_MS)).toBe(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forgets an aborted waiter, giving its place to the next one', async () => {
    const pacer = createPacer({ limit: 1 });
    await pacer.admit();
    const controller = new AbortController();
    const cancelled = expect(pacer.admit(controller.signal)).rejects.toThrow(/abort/i);
    const admitted = vi.fn();
    void pacer.admit().then(admitted);
    controller.abort();
    await cancelled;
    await vi.advanceTimersByTimeAsync(BUDGET_WINDOW_MS);
    expect(admitted).toHaveBeenCalled();
  });

  it('leaves no timer once the only waiter is aborted', async () => {
    const pacer = createPacer({ limit: 1 });
    await pacer.admit();
    const controller = new AbortController();
    const cancelled = expect(pacer.admit(controller.signal)).rejects.toThrow(/abort/i);
    controller.abort();
    await cancelled;
    expect(vi.getTimerCount()).toBe(0);
  });
});
