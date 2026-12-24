// An automatic poll can spend a minute waiting for the request budget. Hiding
// the page or switching auto-refresh off must end it there, before it reads.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPacer, REQUEST_BUDGET } from '../sdk/pacer';
import { CONFIG, createFakeChain, fakeDoc } from '../test/fakeChain';
import { createPoller } from './poller';
import { createQaStore } from './qaStore';
import { createSource } from './source';

let chain = createFakeChain(0);
vi.mock('../sdk/client', () => ({ getConnectedSdk: async () => chain.sdk }));

const NOON = Date.UTC(2026, 11, 24, 12);
const SEC = 1_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  chain = createFakeChain(NOON);
  // Enough writers for the load to use up the whole minute's budget.
  chain.docs.admin = Array.from({ length: 92 }, (_, i) =>
    fakeDoc(`admin-${i}`, 'root', { identity: `writer-${i}`, label: `w${i}` }, 1),
  );
});
afterEach(() => vi.useRealTimers());

async function waitingPoll() {
  const store = createQaStore(createSource(CONFIG, createPacer()));
  const load = store.load();
  await vi.advanceTimersByTimeAsync(0);
  await load;
  expect(chain.dispatched).toHaveLength(REQUEST_BUDGET);

  const page = { visible: true };
  const poller = createPoller({
    poll: (signal) => store.poll(signal),
    isVisible: () => page.visible,
  });
  poller.setEnabled(true);
  // The poll starts at 30 s and waits for a place in the budget.
  await vi.advanceTimersByTimeAsync(31 * SEC);
  expect(chain.dispatched).toHaveLength(REQUEST_BUDGET);

  const setVisible = (visible: boolean) => {
    page.visible = visible;
    poller.visibilityChanged();
  };
  return { store, poller, setVisible };
}

type Waiting = Awaited<ReturnType<typeof waitingPoll>>;

describe.each([
  ['hiding the page', (w: Waiting) => w.setVisible(false), (w: Waiting) => w.setVisible(true)],
  [
    'switching auto-refresh off',
    (w: Waiting) => w.poller.setEnabled(false),
    (w: Waiting) => w.poller.setEnabled(true),
  ],
])('%s while a poll waits for the budget', (_name, stop, resume) => {
  it('reads nothing, keeps the data as old as it was, and resumes at once', async () => {
    const waiting = await waitingPoll();
    const { store, poller } = waiting;

    stop(waiting);
    await vi.advanceTimersByTimeAsync(30 * SEC);
    expect(chain.dispatched).toHaveLength(REQUEST_BUDGET);
    expect(store.getState().updatedAt).toBe(NOON);
    expect(store.getState().refreshFailed).toBe(false);

    resume(waiting);
    await vi.advanceTimersByTimeAsync(0);
    expect(chain.dispatched.length).toBeGreaterThan(REQUEST_BUDGET);
    expect(store.getState().updatedAt).toBe(Date.now());
    poller.dispose();
    store.dispose();
  });
});

describe('a manual refresh waiting for the budget', () => {
  it('is not cancelled by hiding the page', async () => {
    const waiting = await waitingPoll();
    const manual = waiting.store.reconcile();
    waiting.setVisible(false);
    await vi.advanceTimersByTimeAsync(3 * 60 * SEC);
    await manual;
    expect(chain.dispatched.length).toBeGreaterThan(REQUEST_BUDGET);
    expect(waiting.store.getState().updatedAt).toBeGreaterThan(NOON);
    waiting.poller.dispose();
    waiting.store.dispose();
  });
});
