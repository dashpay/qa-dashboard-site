import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPoller, type Poller } from './poller';

const SEC = 1_000;
let visible = true;
let poller: Poller;

beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
});
afterEach(() => {
  poller.dispose();
  vi.useRealTimers();
});

function start(poll: () => Promise<void>) {
  poller = createPoller({ poll, isVisible: () => visible });
  poller.setEnabled(true);
  return poller;
}
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
function setVisible(value: boolean) {
  visible = value;
  poller.visibilityChanged();
}

describe('createPoller', () => {
  it('polls every 30 seconds', async () => {
    const poll = vi.fn(async () => {});
    start(poll);
    await tick(29 * SEC);
    expect(poll).toHaveBeenCalledTimes(0);
    await tick(1 * SEC);
    await tick(60 * SEC);
    expect(poll).toHaveBeenCalledTimes(3);
  });

  it('stops while hidden and polls at once on return when stale', async () => {
    const poll = vi.fn(async () => {});
    start(poll);
    setVisible(false);
    await tick(300 * SEC);
    expect(poll).toHaveBeenCalledTimes(0);
    setVisible(true);
    await tick(0);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('waits out the rest of the interval on a quick return', async () => {
    const poll = vi.fn(async () => {});
    start(poll);
    setVisible(false);
    await tick(10 * SEC);
    setVisible(true);
    await tick(19 * SEC);
    expect(poll).toHaveBeenCalledTimes(0);
    await tick(1 * SEC);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('backs off 60, 120, then 300 seconds and recovers', async () => {
    let failing = true;
    const poll = vi.fn(async () => {
      if (failing) throw new Error('offline');
    });
    start(poll);
    await tick(30 * SEC);
    let calls = 1;
    for (const wait of [60, 120, 300, 300]) {
      await tick((wait - 1) * SEC);
      expect(poll).toHaveBeenCalledTimes(calls);
      await tick(1 * SEC);
      expect(poll).toHaveBeenCalledTimes(++calls);
    }
    failing = false;
    await tick(300 * SEC);
    await tick(30 * SEC);
    expect(poll).toHaveBeenCalledTimes(calls + 2);
  });

  it('never overlaps polls', async () => {
    let finish: () => void = () => {};
    const poll = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    start(poll);
    await tick(600 * SEC);
    setVisible(false);
    setVisible(true);
    poller.setEnabled(false);
    poller.setEnabled(true);
    await tick(600 * SEC);
    expect(poll).toHaveBeenCalledTimes(1);
    finish();
    await tick(30 * SEC);
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it('does nothing while switched off', async () => {
    const poll = vi.fn(async () => {});
    start(poll);
    poller.setEnabled(false);
    await tick(300 * SEC);
    expect(poll).toHaveBeenCalledTimes(0);
    poller.setEnabled(true);
    await tick(0);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('schedules nothing after dispose, even when a poll ends late', async () => {
    let finish: () => void = () => {};
    const poll = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    start(poll);
    await tick(30 * SEC);
    poller.dispose();
    finish();
    await tick(600 * SEC);
    expect(poll).toHaveBeenCalledTimes(1);
  });
});
