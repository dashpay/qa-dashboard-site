// The stream, the poller and the store together: a match makes the store's own
// proved reads run, and without a stream the page polls as it always did.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_FILTER } from '../sdk/events';
import { CONFIG, createFakeChain, fakeDoc } from '../test/fakeChain';
import { createFakeStreams, TOO_OLD } from '../test/fakeEvents';
import { LIVE_INTERVAL_MS, POLL_INTERVAL_MS, READ_GAP_MS } from './poller';
import { createQaStore, type QaStore } from './qaStore';
import { createRefresher, type Refresher } from './refresher';
import { createSource } from './source';

let chain = createFakeChain(0);
vi.mock('../sdk/client', () => ({ getConnectedSdk: async () => chain.sdk }));
vi.mock('../sdk/pacer', () => ({
  gatewayPacer: { admit: async (s?: AbortSignal) => s?.throwIfAborted() },
}));

const NOON = Date.UTC(2026, 11, 24, 12);
let streams = createFakeStreams();
let store: QaStore;
let refresher: Refresher;
let visible = true;

/** Let time pass; blocks keep coming. */
async function tick(ms = 0) {
  chain.timeMs = Date.now() + ms;
  await vi.advanceTimersByTimeAsync(ms);
}
const record = (id: string, owner = 'alice') =>
  chain.docs.testRun.push(
    fakeDoc(id, owner, { testId: 'A-1', app: 0, result: 'pass', network: 1, buildRef: 'b' }, Date.now()),
  );
const shown = () =>
  store
    .getState()
    .runs.map((r) => r.documentId)
    .sort();
const polls = () => chain.queries.filter((q) => q.documentTypeName === 'testSession').length;

async function start() {
  store = createQaStore(createSource(CONFIG));
  const load = store.load();
  await tick();
  await load;
  refresher = createRefresher({
    store,
    openEvents: streams.open,
    isVisible: () => visible,
  });
  refresher.setEnabled(true);
  await tick();
}

/** A live stream, with the poll that closes the gap before it made. */
async function startLive() {
  await start();
  streams.last().checkpoint(100);
  await tick(READ_GAP_MS);
  chain.queries.length = 0;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  visible = true;
  streams = createFakeStreams();
  chain = createFakeChain(NOON);
  chain.docs.app = [fakeDoc('app0', 'root', { code: 0, name: 'AppX' }, 1)];
  chain.docs.testCase = [fakeDoc('case1', 'root', { testId: 'A-1', app: 0 }, 1)];
  chain.docs.admin = [fakeDoc('admin-a', 'root', { identity: 'alice', label: 'a' }, 1)];
});
afterEach(() => {
  refresher.dispose();
  store.dispose();
  vi.useRealTimers();
});

describe('with a live stream', () => {
  it('reads a match at once, with the proved reads of a poll', async () => {
    await startLive();
    await tick(40_000);
    expect(polls()).toBe(0);
    record('r1');
    streams.last().match(Date.now(), 0);
    await tick();
    expect(shown()).toEqual(['r1']);
    expect(polls()).toBe(1);
  });

  it('reads a burst of matches together', async () => {
    await startLive();
    await tick(40_000);
    for (const id of ['r1', 'r2', 'r3', 'r4']) {
      await tick(1_000);
      record(id);
      streams.last().match(Date.now(), 0);
    }
    await tick(READ_GAP_MS);
    expect(shown()).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(polls()).toBe(2);
  });

  it('asks again when the node that answers is behind, but not for ever', async () => {
    await startLive();
    await tick(40_000);
    record('r1');
    const behind = Date.now() - 1;
    chain.lag = () => behind;
    streams.last().match(Date.now(), 0);
    await tick();
    expect(shown()).toEqual([]);
    chain.lag = undefined;
    await tick(READ_GAP_MS);
    expect(shown()).toEqual(['r1']);

    chain.queries.length = 0;
    streams.last().match(Date.now() + 3_600_000, 0);
    await tick(LIVE_INTERVAL_MS - 1);
    expect(polls()).toBe(3);
  });

  it('does not read again for a change already read', async () => {
    await startLive();
    streams.last().match(NOON, 0);
    await tick(READ_GAP_MS);
    expect(polls()).toBe(0);
  });

  it('reads the runs of a new admin with the match that lists it', async () => {
    await startLive();
    await tick(40_000);
    chain.docs.admin.push(fakeDoc('admin-b', 'root', { identity: 'bob', label: 'b' }, Date.now()));
    record('bob-run', 'bob');
    streams.last().match(Date.now(), ADMIN_FILTER);
    await tick();
    expect(shown()).toEqual(['bob-run']);
  });

  it('still finds a run no node told of, by the slower check', async () => {
    await startLive();
    record('left-out');
    await tick(LIVE_INTERVAL_MS - 1);
    expect(shown()).toEqual([]);
    await tick(1);
    expect(shown()).toEqual(['left-out']);
  });

  it('polls every 30 s through a gap, and reads at once when it ends', async () => {
    await startLive();
    streams.last().send({ type: 'interrupted' });
    record('r1');
    await tick(POLL_INTERVAL_MS - 1);
    expect(shown()).toEqual([]);
    await tick(1);
    expect(shown()).toEqual(['r1']);
    await tick(READ_GAP_MS);
    record('r2');
    expect(streams.opened).toHaveLength(2);
    streams.last().checkpoint(101);
    await tick();
    expect(shown()).toEqual(['r1', 'r2']);
  });
});

describe('without a stream', () => {
  it('polls exactly every 30 s when the subscription is refused', async () => {
    streams.refuse = TOO_OLD;
    await start();
    chain.queries.length = 0;
    await tick(POLL_INTERVAL_MS - 1);
    expect(chain.queries).toHaveLength(0);
    for (let poll = 1; poll <= 5; poll++) {
      await tick(poll === 1 ? 1 : POLL_INTERVAL_MS);
      expect(polls()).toBe(poll);
    }
  });
});

describe('leaving', () => {
  it('ends the stream and the polls while the page is hidden', async () => {
    await startLive();
    visible = false;
    refresher.visibilityChanged();
    await tick(10 * 60_000);
    expect(streams.opened).toHaveLength(1);
    expect(streams.last().closed).toBe(true);
    expect(chain.queries).toHaveLength(0);

    record('meanwhile');
    visible = true;
    refresher.visibilityChanged();
    await tick();
    expect(streams.last().from).toBe(101n);
    expect(shown()).toEqual(['meanwhile']);
  });

  it('opens nothing while auto-refresh is off', async () => {
    await start();
    refresher.setEnabled(false);
    await tick(10 * 60_000);
    expect(streams.opened.every((s) => s.closed)).toBe(true);
    expect(streams.opened).toHaveLength(1);
  });

  it('drops the old stream with its contract', async () => {
    await startLive();
    const old = streams.last();
    const oldStore = store;
    refresher.dispose();
    store.dispose();
    await startLive();
    const before = oldStore.getState();
    old.match(Date.now() + 1, 0);
    await tick(READ_GAP_MS);
    expect(oldStore.getState()).toBe(before);
    expect(old.closed).toBe(true);
    expect(streams.last()).not.toBe(old);
    expect(polls()).toBe(0);
  });

  it('follows sessions once the contract has them', async () => {
    chain.hasSessions = false;
    await start();
    expect(streams.last().sessions).toBe(false);
    chain.hasSessions = true;
    void store.reconcile();
    await tick();
    expect(streams.opened.map((s) => [s.sessions, s.closed])).toEqual([
      [false, true],
      [true, false],
    ]);
  });
});
