import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG, createFakeChain, deferred, fakeDoc, type Query } from '../test/fakeChain';
import { createQaStore, runsLoaded } from './qaStore';
import { createSource } from './source';

let chain = createFakeChain(0);
vi.mock('../sdk/client', () => ({ getConnectedSdk: async () => chain.sdk }));
// The budget has its own tests; here it would only slow the large scans down.
vi.mock('../sdk/pacer', () => ({
  gatewayPacer: { admit: async (s?: AbortSignal) => s?.throwIfAborted() },
}));

const NOON = Date.UTC(2026, 11, 24, 12, 0, 0);
const MIN = 60_000;
/** Device clock; the fake chain's block time follows it. */
let clock = NOON;
function at(minutes: number) {
  clock = NOON + minutes * MIN;
  chain.timeMs = clock;
}

const runDoc = (id: string, owner: string, minute: number, extra: Record<string, unknown> = {}) =>
  fakeDoc(id, owner, { testId: 'A-1', app: 0, result: 'pass', network: 1, buildRef: 'b1', ...extra }, NOON + minute * MIN);
const adminDoc = (identity: string) => fakeDoc(`admin-${identity}`, 'root', { identity, label: identity }, 1);
const sessionDoc = (id: string, owner: string, minute: number) =>
  fakeDoc(
    id,
    owner,
    { agent: 'bot', app: 0, network: 1, buildRef: 'b1', status: 'active', ttlMinutes: 480, plannedCount: 1 },
    NOON + minute * MIN,
  );

const newStore = () => createQaStore(createSource(CONFIG), () => clock);
const ids = (store: ReturnType<typeof newStore>) =>
  store
    .getState()
    .runs.map((r) => r.documentId)
    .sort();
const ownerQueries = (owner: string) =>
  chain.queries.filter((q) => q.where?.some((w) => w[0] === '$ownerId' && w[2] === owner));
const isFullScan = (q: Query) => q.documentTypeName === 'testRun' && !q.where;

beforeEach(() => {
  chain = createFakeChain(NOON);
  clock = NOON;
  chain.docs.app = [fakeDoc('app0', 'root', { code: 0, name: 'AppX' }, 1)];
  chain.docs.testCase = [fakeDoc('case1', 'root', { testId: 'A-1', app: 0 }, 1)];
  chain.docs.admin = [adminDoc('alice')];
  chain.docs.testRun = [runDoc('r0', 'alice', -60)];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
});

describe('load', () => {
  it('loads cases, runs, sessions and admins', async () => {
    chain.docs.testSession = [sessionDoc('s1', 'alice', -1)];
    const store = newStore();
    await store.load();
    const state = store.getState();
    expect(state.status).toBe('ready');
    expect(ids(store)).toEqual(['r0']);
    expect(state.sessions.map((s) => s.app)).toEqual(['AppX']);
    expect(state.sessionsSupported).toBe(true);
    expect(state.chainNow).toBe(NOON);
    expect(state.admins.get('alice')).toBe('alice');
    expect(state.historyComplete).toBe(true);
    expect(state.refreshFailed).toBe(false);
    expect(state.updatedAt).toBe(NOON);
  });

  it('hides sessions without an error when the contract has no testSession', async () => {
    chain.hasSessions = false;
    const store = newStore();
    await store.load();
    await store.poll();
    expect(store.getState().sessionsSupported).toBe(false);
    expect(store.getState().refreshFailed).toBe(false);
    expect(chain.queries.some((q) => q.documentTypeName === 'testSession')).toBe(false);
  });

  it('shows sessions after a later full scan finds the updated contract', async () => {
    chain.hasSessions = false;
    const store = newStore();
    await store.load();
    chain.hasSessions = true;
    chain.docs.testSession = [sessionDoc('s1', 'alice', 0)];
    at(1);
    await store.reconcile();
    await store.poll();
    expect(store.getState().sessions).toHaveLength(1);
  });

  it('fails when not even the first page of runs can be read', async () => {
    chain.fail = (q) => (isFullScan(q) ? new Error('offline') : undefined);
    const store = newStore();
    await store.load();
    expect(store.getState().status).toBe('error');
    expect(store.getState().error?.message).toBe('offline');
  });

  it('keeps a partial history, says so, and retries on the next poll', async () => {
    chain.docs.testRun = Array.from({ length: 150 }, (_, i) => runDoc(`r${1000 + i}`, 'alice', -60));
    chain.fail = (q) => (isFullScan(q) && q.startAfter ? new Error('last page') : undefined);
    const store = newStore();
    await store.load();
    expect(store.getState().status).toBe('ready');
    expect(store.getState().runs).toHaveLength(100);
    expect(store.getState().historyComplete).toBe(false);
    expect(store.getState().refreshFailed).toBe(true);
    await expect(store.poll()).rejects.toThrow();
    chain.fail = undefined;
    await store.poll();
    expect(store.getState().runs).toHaveLength(150);
    expect(store.getState().historyComplete).toBe(true);
    expect(store.getState().refreshFailed).toBe(false);
  });

  it('learns a removed writer from row 20,001 and keeps reading it', async () => {
    chain.docs.testRun = Array.from({ length: 20_000 }, (_, i) =>
      runDoc(`r${String(i).padStart(6, '0')}`, 'alice', -60),
    );
    chain.docs.testRun.push(runDoc('zzz', 'ghost', -30));
    const store = newStore();
    await store.load();
    expect(store.getState().runs).toHaveLength(20_001);
    expect(store.getState().historyComplete).toBe(true);
    chain.docs.testRun.push(runDoc('later', 'ghost', 1));
    at(2);
    await store.poll();
    expect(ids(store)).toContain('later');
    expect(ownerQueries('ghost').length).toBeGreaterThan(0);
  });
});

describe('writer coverage', () => {
  it('reads an admin discovered later from the first load on', async () => {
    const store = newStore();
    await store.load();
    at(1);
    chain.docs.admin.push(adminDoc('bob'));
    chain.docs.testRun.push(runDoc('bob-run', 'bob', 1));
    at(2);
    await store.poll();
    expect(ids(store)).toEqual(['r0']);
    at(5);
    await store.poll();
    expect(ids(store)).toEqual(['bob-run', 'r0']);
    expect(ownerQueries('bob')[0].where?.[1]).toEqual(['$createdAt', '>=', NOON]);
  });

  it('still reads an admin who was removed', async () => {
    chain.docs.admin.push(adminDoc('bob'));
    const store = newStore();
    await store.load();
    at(1);
    chain.docs.testRun.push(runDoc('last', 'bob', 1));
    chain.docs.admin = [adminDoc('alice')];
    at(6);
    await store.poll();
    expect(store.getState().admins.has('bob')).toBe(false);
    expect(ids(store)).toContain('last');
  });

  it('takes each watermark from that writer\'s own proofs, not newer reads', async () => {
    const store = newStore();
    await store.load();
    chain.docs.testRun.push(runDoc('slow', 'alice', 1));
    at(3);
    chain.lag = (q) => (q.where?.[0][0] === '$ownerId' ? NOON + 0.5 * MIN : undefined);
    await store.poll();
    expect(ids(store)).toEqual(['r0']);
    expect(store.getState().coverage.get('alice')?.watermark).toBe(NOON + 0.5 * MIN);
    chain.lag = undefined;
    at(4);
    await store.poll();
    expect(ids(store)).toEqual(['r0', 'slow']);
  });

  it('keeps a writer\'s watermark when its read fails', async () => {
    const store = newStore();
    await store.load();
    const before = store.getState().coverage.get('alice')!.watermark;
    at(1);
    chain.fail = (q) => (q.where?.[0][0] === '$ownerId' ? new Error('nope') : undefined);
    await expect(store.poll()).rejects.toThrow();
    expect(store.getState().coverage.get('alice')!.watermark).toBe(before);
    expect(store.getState().refreshFailed).toBe(true);
    expect(store.getState().updatedAt).toBe(NOON);
  });

  it('reloads admins when an unknown identity appears', async () => {
    const store = newStore();
    await store.load();
    at(1);
    chain.docs.admin.push(adminDoc('carol'));
    chain.docs.testSession = [sessionDoc('s1', 'carol', 1)];
    await store.poll();
    expect(store.getState().admins.has('carol')).toBe(true);
  });

  it('finds a writer no admin read ever saw with the hourly scan', async () => {
    const store = newStore();
    await store.load();
    chain.docs.testRun.push(runDoc('transient', 'mallory', 1));
    at(10);
    await store.poll();
    expect(ids(store)).toEqual(['r0']);
    at(61);
    await store.poll();
    expect(ids(store)).toEqual(['r0', 'transient']);
  });
});

const covered = (store: ReturnType<typeof newStore>) => {
  const { coverage, sessions, chainNow } = store.getState();
  return runsLoaded(coverage, sessions[0], chainNow);
};

describe('session progress coverage', () => {

  it('backfills a session older than the writer\'s coverage', async () => {
    chain.docs.testRun.push(runDoc('early', 'bob', -100, { sessionId: 's1' }));
    chain.docs.testSession = [sessionDoc('s1', 'bob', -120)];
    const store = newStore();
    await store.load();
    expect(covered(store)).toBe(true);
    expect(store.getState().coverage.get('bob')?.from).toBe(NOON - 120 * MIN);
    expect(ownerQueries('bob')[0].where?.[1]).toEqual(['$createdAt', '>=', NOON - 120 * MIN]);
  });

  it('is unavailable until the backfill succeeds', async () => {
    chain.docs.testSession = [sessionDoc('s1', 'alice', -120)];
    chain.fail = (q) => (q.where?.[0][0] === '$ownerId' ? new Error('nope') : undefined);
    const store = newStore();
    await store.load();
    expect(covered(store)).toBe(false);
    chain.fail = undefined;
    await store.poll();
    expect(covered(store)).toBe(true);
  });

  it('keeps the previous sessions when the scan cannot finish', async () => {
    chain.docs.testSession = [sessionDoc('s1', 'alice', -1)];
    const store = newStore();
    await store.load();
    chain.fail = (q) => (q.documentTypeName === 'testSession' ? new Error('nope') : undefined);
    at(1);
    await expect(store.poll()).rejects.toThrow();
    expect(store.getState().sessions).toHaveLength(1);
    expect(store.getState().chainNow).toBe(NOON);
  });
});

describe('runs are only ever added', () => {
  const rowRead = (q: Query) => q.where?.[0][0] === 'app';

  it('keeps a polled run when a slower row refresh finishes after it', async () => {
    const store = newStore();
    await store.load();
    const gate = deferred();
    chain.gate = (q) => (rowRead(q) ? gate.promise : undefined);
    const row = store.refreshTest('A-1', 'AppX');
    await vi.waitFor(() => expect(chain.queries.some(rowRead)).toBe(true));
    chain.docs.testRun.push(runDoc('new', 'alice', 1));
    at(2);
    await store.poll();
    gate.release();
    await row;
    expect(ids(store)).toEqual(['new', 'r0']);
  });

  it('keeps a row-refreshed run when a slower poll finishes after it', async () => {
    const store = newStore();
    await store.load();
    const gate = deferred();
    const ownerRead = (q: Query) => q.where?.[0][0] === '$ownerId';
    chain.gate = (q) => (ownerRead(q) ? gate.promise : undefined);
    chain.queries = [];
    const poll = store.poll();
    await vi.waitFor(() => expect(chain.queries.some(ownerRead)).toBe(true));
    chain.docs.testRun.push(runDoc('new', 'alice', 1));
    at(2);
    await store.refreshTest('A-1', 'AppX');
    gate.release();
    await poll;
    expect(ids(store)).toEqual(['new', 'r0']);
  });
});

describe('generations', () => {
  it('drops responses that arrive after dispose', async () => {
    const gate = deferred();
    chain.gate = (q) => (q.documentTypeName === 'testCase' ? gate.promise : undefined);
    const store = newStore();
    const listener = vi.fn();
    const load = store.load();
    store.subscribe(listener);
    store.dispose();
    gate.release();
    await load;
    expect(store.getState().status).toBe('loading');
    expect(listener).not.toHaveBeenCalled();
  });

  it('drops the responses of a load that a newer one replaced', async () => {
    const gate = deferred();
    let held = true;
    chain.gate = (q) => (q.documentTypeName === 'testCase' && held ? gate.promise : undefined);
    const store = newStore();
    const first = store.load();
    await vi.waitFor(() => expect(chain.queries.some((q) => q.documentTypeName === 'testCase')).toBe(true));
    held = false;
    chain.docs.testRun.push(runDoc('new', 'alice', 0));
    await store.load();
    gate.release();
    await first;
    expect(ids(store)).toEqual(['new', 'r0']);
  });
});

describe('reconcile', () => {
  it('reloads the catalog and reports how many runs are new', async () => {
    const store = newStore();
    await store.load();
    chain.docs.testCase.push(fakeDoc('case2', 'root', { testId: 'A-2', app: 0 }, 1));
    chain.docs.testRun.push(runDoc('new', 'alice', 1));
    at(2);
    expect(await store.reconcile()).toBe(1);
    expect(store.getState().cases).toHaveLength(2);
  });
});

const isOwnerRead = (q: Query) => q.where?.[0][0] === '$ownerId';
const isSessionRead = (q: Query) => q.documentTypeName === 'testSession';

describe('coverage up to the session snapshot', () => {
  async function covering() {
    chain.docs.testSession = [sessionDoc('s1', 'alice', -1)];
    const store = newStore();
    await store.load();
    expect(covered(store)).toBe(true);
    return store;
  }

  it('is lost while the writer read fails behind a newer session proof, then recovers', async () => {
    const store = await covering();
    at(5);
    chain.fail = (q) => (isOwnerRead(q) ? new Error('nope') : undefined);
    await expect(store.poll()).rejects.toThrow();
    expect(store.getState().chainNow).toBe(NOON + 5 * MIN);
    expect(covered(store)).toBe(false);
    chain.fail = undefined;
    await store.poll();
    expect(covered(store)).toBe(true);
  });

  it('is lost while the writer proof lags the session proof, then recovers', async () => {
    const store = await covering();
    at(5);
    chain.lag = (q) => (isOwnerRead(q) ? NOON + 4 * MIN : undefined);
    await store.poll();
    expect(covered(store)).toBe(false);
    expect(ids(store)).toEqual(['r0']);
    chain.lag = undefined;
    await store.poll();
    expect(covered(store)).toBe(true);
  });

  it('does not blink while a healthy poll is in flight', async () => {
    const store = await covering();
    const seen: boolean[] = [];
    store.subscribe(() => seen.push(covered(store)));
    at(5);
    await store.poll();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(false);
  });

  it('keeps the coverage unchanged when a writer proof has no time', async () => {
    const store = await covering();
    const before = store.getState().coverage.get('alice');
    at(5);
    chain.proof = (q) => (isOwnerRead(q) ? { timeMs: undefined as never } : undefined);
    await expect(store.poll()).rejects.toThrow();
    expect(store.getState().coverage.get('alice')).toEqual(before);
  });
});

describe('session snapshots only move forward', () => {
  const lease = () => {
    const doc = sessionDoc('s1', 'alice', 0);
    doc.properties.ttlMinutes = 10;
    return doc;
  };

  it('keeps an expiry when a lagging proof would undo it', async () => {
    chain.docs.testSession = [lease()];
    const store = newStore();
    await store.load();
    at(10);
    chain.height = 200;
    await store.poll();
    expect(store.getState().chainNow).toBe(NOON + 10 * MIN);
    chain.height = 199;
    chain.timeMs -= 1;
    await expect(store.poll()).rejects.toThrow();
    expect(store.getState().chainNow).toBe(NOON + 10 * MIN);
    expect(store.getState().refreshFailed).toBe(true);
  });

  it('keeps a finished session gone when an older proof still has it', async () => {
    chain.docs.testSession = [lease()];
    const store = newStore();
    await store.load();
    chain.docs.testSession = [];
    at(2);
    chain.height = 200;
    await store.poll();
    expect(store.getState().sessions).toHaveLength(0);
    chain.docs.testSession = [lease()];
    chain.height = 150;
    await expect(store.poll()).rejects.toThrow();
    expect(store.getState().sessions).toHaveLength(0);
  });

  it.each([
    ['a lower height', 99, 1],
    ['an earlier block time', 101, -1],
  ])('rejects %s', async (_name, height, minutes) => {
    const store = newStore();
    await store.load();
    chain.height = height;
    at(minutes);
    await expect(store.poll()).rejects.toThrow();
    expect(store.getState().chainNow).toBe(NOON);
  });

  it('starts over after a new load', async () => {
    chain.height = 500;
    const store = newStore();
    await store.load();
    chain.height = 100;
    await store.load();
    expect(store.getState().chainNow).toBe(NOON);
    expect(store.getState().refreshFailed).toBe(false);
  });
});

describe('cancellation', () => {
  it('stops reissuing and paging once disposed, leaving no timer', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(NOON);
    chain.docs.testRun = Array.from({ length: 250 }, (_, i) => runDoc(`r${1000 + i}`, 'alice', -60));
    chain.gate = (q) => (isFullScan(q) ? new Promise<void>(() => {}) : undefined);
    const store = newStore();
    const load = store.load();
    await vi.advanceTimersByTimeAsync(1_000);
    const sent = chain.queries.length;
    store.dispose();
    await load;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(chain.queries).toHaveLength(sent);
    vi.useRealTimers();
  });

  it('ignores a late answer and asks for no further page', async () => {
    chain.docs.testRun = Array.from({ length: 250 }, (_, i) => runDoc(`r${1000 + i}`, 'alice', -60));
    const gate = deferred();
    chain.gate = (q) => (isFullScan(q) ? gate.promise : undefined);
    const store = newStore();
    const load = store.load();
    await vi.waitFor(() => expect(chain.queries.some(isFullScan)).toBe(true));
    store.dispose();
    gate.release();
    await load;
    expect(chain.queries.filter(isFullScan)).toHaveLength(1);
  });

  it('resolves, rather than fails, a poll whose generation ended', async () => {
    const store = newStore();
    await store.load();
    const gate = deferred();
    chain.gate = (q) => (isSessionRead(q) ? gate.promise : undefined);
    const poll = store.poll();
    await vi.waitFor(() => expect(chain.queries.filter(isSessionRead)).toHaveLength(2));
    store.dispose();
    await expect(poll).resolves.not.toThrow();
    gate.release();
  });
});

describe('queued automatic polls', () => {
  it('read nothing when no longer wanted by the time they start', async () => {
    const store = newStore();
    await store.load();
    const gate = deferred();
    let held = true;
    chain.gate = (q) => (isSessionRead(q) && held ? gate.promise : undefined);
    chain.queries = [];
    const manual = store.reconcile();
    await vi.waitFor(() => expect(chain.queries.some(isSessionRead)).toBe(true));
    const hidden = new AbortController();
    const automatic = store.poll(hidden.signal);
    hidden.abort();
    held = false;
    gate.release();
    await manual;
    await expect(automatic).resolves.toBe('skipped');
    expect(chain.queries.filter(isSessionRead)).toHaveLength(1);
  });
});

describe('cancelled automatic polls', () => {
  /** A held read of the given kind, so that a poll can be cancelled inside it. */
  function holding(match: (q: Query) => boolean) {
    const gate = deferred();
    let held = true;
    chain.gate = (q) => (held && match(q) ? gate.promise : undefined);
    return () => {
      held = false;
      gate.release();
    };
  }

  it('leave freshness alone and publish nothing', async () => {
    const store = newStore();
    await store.load();
    at(1);
    chain.docs.testSession = [sessionDoc('s1', 'alice', 1)];
    const release = holding((q) => q.documentTypeName === 'testSession');
    const hidden = new AbortController();
    chain.queries = [];
    const poll = store.poll(hidden.signal);
    await vi.waitFor(() => expect(chain.queries).toHaveLength(1));
    hidden.abort();
    await expect(poll).resolves.toBe('skipped');
    release();
    expect(chain.queries).toHaveLength(1);
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getState().updatedAt).toBe(NOON);
    expect(store.getState().refreshFailed).toBe(false);
  });

  it('leave a due full scan still due', async () => {
    const store = newStore();
    await store.load();
    at(61);
    const release = holding(isFullScan);
    const hidden = new AbortController();
    chain.queries = [];
    const poll = store.poll(hidden.signal);
    await vi.waitFor(() => expect(chain.queries.some(isFullScan)).toBe(true));
    hidden.abort();
    await expect(poll).resolves.toBe('skipped');
    release();
    chain.queries = [];
    await store.poll();
    expect(chain.queries.some(isFullScan)).toBe(true);
  });

  it('still remember a writer whose read they cancelled', async () => {
    const store = newStore();
    await store.load();
    chain.docs.admin.push(adminDoc('bob'));
    at(5);
    const release = holding((q) => isOwnerRead(q) && q.where?.[0][2] === 'bob');
    const hidden = new AbortController();
    const poll = store.poll(hidden.signal);
    await vi.waitFor(() => expect(ownerQueries('bob')).toHaveLength(1));
    hidden.abort();
    await poll;
    release();
    chain.docs.admin = [adminDoc('alice')];
    chain.docs.testRun.push(runDoc('bob-run', 'bob', 4));
    at(11);
    await store.poll();
    expect(ids(store)).toContain('bob-run');
  });
});

describe('a row refresh that outlives its lookups', () => {
  const rowRead = (q: Query) => q.where?.[0][0] === 'app';

  async function heldRowRefresh(change: () => void) {
    const store = newStore();
    await store.load();
    chain.docs.testRun.push(runDoc('row-only', 'alice', 0));
    const gate = deferred();
    chain.gate = (q) => (rowRead(q) ? gate.promise : undefined);
    const row = store.refreshTest('A-1', 'AppX');
    await vi.waitFor(() => expect(chain.queries.some(rowRead)).toBe(true));
    // From here on only the held response still carries that run.
    chain.docs.testRun.pop();
    change();
    await store.reconcile();
    gate.release();
    await row;
    return ids(store);
  }

  it('is dropped when the lookups were replaced meanwhile', async () => {
    const after = await heldRowRefresh(() => {
      chain.docs.app.push(fakeDoc('app1', 'root', { code: 1, name: 'AppY' }, 1));
    });
    expect(after).toEqual(['r0']);
  });

  it('is kept when a full scan found the same lookups', async () => {
    expect(await heldRowRefresh(() => {})).toEqual(['r0', 'row-only']);
  });
});
