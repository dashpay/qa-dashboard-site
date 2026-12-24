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

function start(poll: Parameters<typeof createPoller>[0]['poll']) {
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

  it('resumes at once after 30 s hidden, even while backing off', async () => {
    const poll = vi.fn(async () => {
      throw new Error('offline');
    });
    start(poll);
    await tick(30 * SEC);
    await tick(60 * SEC); // second failure: next try is 120 s away
    expect(poll).toHaveBeenCalledTimes(2);
    setVisible(false);
    await tick(31 * SEC);
    setVisible(true);
    await tick(0);
    expect(poll).toHaveBeenCalledTimes(3);
  });

  it('keeps the rest of the backoff after a shorter absence', async () => {
    const poll = vi.fn(async () => {
      throw new Error('offline');
    });
    start(poll);
    await tick(30 * SEC);
    setVisible(false);
    await tick(20 * SEC);
    setVisible(true);
    await tick(39 * SEC);
    expect(poll).toHaveBeenCalledTimes(1);
    await tick(1 * SEC);
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it('lets queued work ask whether it is still wanted', async () => {
    let wanted: () => boolean = () => false;
    const poll = vi.fn(async (stillWanted: () => boolean) => {
      wanted = stillWanted;
    });
    start(poll);
    await tick(30 * SEC);
    expect(wanted()).toBe(true);
    setVisible(false);
    expect(wanted()).toBe(false);
    setVisible(true);
    poller.setEnabled(false);
    expect(wanted()).toBe(false);
    poller.setEnabled(true);
    poller.dispose();
    expect(wanted()).toBe(false);
  });

  it('does not count a skipped poll as fresh data or as a recovery', async () => {
    let outcome: 'fail' | 'skip' = 'fail';
    const poll = vi.fn(async (): Promise<'skipped'> => {
      if (outcome === 'fail') throw new Error('offline');
      return 'skipped';
    });
    start(poll);
    await tick(30 * SEC); // failed: backoff 60 s
    outcome = 'skip';
    await tick(60 * SEC); // skipped
    await tick(59 * SEC);
    expect(poll).toHaveBeenCalledTimes(2);
    setVisible(false);
    setVisible(true);
    await tick(0); // the last real poll is old: at once
    expect(poll).toHaveBeenCalledTimes(3);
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
