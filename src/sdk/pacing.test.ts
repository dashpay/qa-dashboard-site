// The request budget seen from the outside: real reads against the fake chain.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQaStore } from '../data/qaStore';
import { createSource } from '../data/source';
import { busiestWindow, CONFIG, createFakeChain, fakeDoc } from '../test/fakeChain';
import { resolveOwnerNames, scanTestRuns, supportsSessions } from './documents';
import { BUDGET_WINDOW_MS, createPacer, REQUEST_BUDGET } from './pacer';

let chain = createFakeChain(0);
vi.mock('./client', () => ({ getConnectedSdk: async () => chain.sdk }));

const NOW = 1_800_000_000_000;
const runDoc = (id: string, owner: string) =>
  fakeDoc(id, owner, { testId: 'A', app: 0, result: 'pass', network: 1, buildRef: 'b' }, 1);

beforeEach(() => {
  chain = createFakeChain(NOW);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the request budget', () => {
  it('paces a 201-page scan without truncating it', async () => {
    chain.docs.testRun = Array.from({ length: 20_001 }, (_, i) =>
      runDoc(`r${String(i).padStart(6, '0')}`, 'o'),
    );
    const scan = scanTestRuns(CONFIG, undefined, { pacer: createPacer() });
    await vi.advanceTimersByTimeAsync(3 * BUDGET_WINDOW_MS);
    expect((await scan).runs).toHaveLength(20_001);
    expect((await scan).complete).toBe(true);
    expect(chain.dispatched).toHaveLength(201);
    expect(busiestWindow(chain.dispatched, BUDGET_WINDOW_MS)).toBeLessThanOrEqual(REQUEST_BUDGET);
  });

  it('paces the reads of 151 writers, and reads every one', async () => {
    const writers = Array.from({ length: 151 }, (_, i) => `writer-${String(i).padStart(3, '0')}`);
    chain.docs.admin = writers.map((w) => fakeDoc(`admin-${w}`, 'root', { identity: w, label: w }, 1));
    chain.docs.testRun = [runDoc('r0', writers[0])];
    const store = createQaStore(createSource(CONFIG, createPacer()));
    const load = store.load();
    await vi.advanceTimersByTimeAsync(3 * BUDGET_WINDOW_MS);
    await load;
    expect(busiestWindow(chain.dispatched, BUDGET_WINDOW_MS)).toBeLessThanOrEqual(REQUEST_BUDGET);
    expect([...store.getState().coverage.values()].filter((c) => c.fetched)).toHaveLength(151);
    expect(store.getState().refreshFailed).toBe(false);
    store.dispose();
  });

  it('counts name lookups and support checks against the same budget', async () => {
    const pacer = createPacer();
    const ids = Array.from({ length: 151 }, (_, i) => `id-${i}`);
    const all = Promise.all([
      resolveOwnerNames(CONFIG, ids, { pacer }),
      ...Array.from({ length: 20 }, () => supportsSessions(CONFIG, { pacer })),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(chain.dispatched).toHaveLength(REQUEST_BUDGET);
    await vi.advanceTimersByTimeAsync(2 * BUDGET_WINDOW_MS);
    await all;
    expect(chain.dispatched).toHaveLength(171);
    expect(busiestWindow(chain.dispatched, BUDGET_WINDOW_MS)).toBe(REQUEST_BUDGET);
  });

  it('counts the reissues of unanswered reads against the same budget', async () => {
    chain.docs.testRun = [runDoc('r0', 'o')];
    chain.gate = () => new Promise<void>(() => {});
    const pacer = createPacer();
    const scans = Array.from({ length: 51 }, () => scanTestRuns(CONFIG, undefined, { pacer }));
    await vi.advanceTimersByTimeAsync(3 * BUDGET_WINDOW_MS);
    for (const scan of await Promise.all(scans)) expect(scan.complete).toBe(false);
    expect(chain.dispatched).toHaveLength(153);
    expect(busiestWindow(chain.dispatched, BUDGET_WINDOW_MS)).toBeLessThanOrEqual(REQUEST_BUDGET);
  });
});
