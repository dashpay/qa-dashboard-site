import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG, createFakeChain, deferred, fakeDoc, type Query } from '../test/fakeChain';
import { buildViews, deriveFilterOptions } from './compute';
import { createQaStore, HISTORY_RELOAD_MS, runsLoaded } from './qaStore';
import { LONGEST_RANGE_MS } from './timeline';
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

describe('past sessions for the timeline', () => {
  const ended = (id: string, minute: number, status = 'completed') => {
    const doc = sessionDoc(id, 'alice', minute);
    doc.properties.status = status;
    return doc;
  };
  const isHistoryRead = (q: Query) =>
    q.documentTypeName === 'testSession' && q.where?.[0][2] !== 'active';
  const history = (store: ReturnType<typeof newStore>) =>
    store
      .getState()
      .sessionHistory.map((s) => s.documentId)
      .sort();

  it('are not read until the timeline asks', async () => {
    chain.docs.testSession = [ended('done', -30)];
    const store = newStore();
    await store.load();
    at(1);
    await store.poll();
    expect(store.getState().sessionHistoryStatus).toBe('idle');
    expect(chain.queries.some(isHistoryRead)).toBe(false);
  });

  it('are read once asked for, every status, as far back as the longest period', async () => {
    chain.docs.testSession = [
      ended('done', -30),
      ended('dropped', -20, 'abandoned'),
      sessionDoc('live', 'alice', -1),
    ];
    const store = newStore();
    await store.load();
    await store.loadSessionHistory();
    expect(store.getState().sessionHistoryStatus).toBe('ready');
    expect(history(store)).toEqual(['done', 'dropped', 'live']);
    expect(chain.queries.find(isHistoryRead)?.where?.[1]).toEqual([
      '$updatedAt',
      '>',
      NOON - LONGEST_RANGE_MS,
    ]);
  });

  it('are read by a load that was still under way when they were asked for', async () => {
    chain.docs.testSession = [ended('done', -30)];
    const store = newStore();
    const loading = store.load();
    void store.loadSessionHistory();
    expect(store.getState().sessionHistoryStatus).toBe('loading');
    await loading;
    expect(history(store)).toEqual(['done']);
  });

  it('are read again only every few minutes while nothing changes', async () => {
    const store = newStore();
    await store.load();
    await store.loadSessionHistory();
    chain.docs.testSession = [ended('done', 0)];
    chain.queries = [];
    at(1);
    await store.poll();
    expect(chain.queries.some(isHistoryRead)).toBe(false);
    expect(history(store)).toEqual([]);
    at(1 + HISTORY_RELOAD_MS / MIN);
    await store.poll();
    expect(history(store)).toEqual(['done']);
  });

  it('are read at once when an active session ends', async () => {
    chain.docs.testSession = [sessionDoc('s1', 'alice', -1)];
    const store = newStore();
    await store.load();
    await store.loadSessionHistory();
    chain.docs.testSession = [ended('s1', -1)];
    at(1);
    await store.poll();
    expect(store.getState().sessions).toHaveLength(0);
    expect(store.getState().sessionHistory.map((s) => [s.documentId, s.status])).toEqual([
      ['s1', 'completed'],
    ]);
  });

  it('keep what was read when a later read fails, and say the refresh failed', async () => {
    chain.docs.testSession = [ended('done', -30)];
    const store = newStore();
    await store.load();
    await store.loadSessionHistory();
    chain.fail = (q) => (isHistoryRead(q) ? new Error('nope') : undefined);
    at(1 + HISTORY_RELOAD_MS / MIN);
    await expect(store.poll()).rejects.toThrow();
    expect(history(store)).toEqual(['done']);
    expect(store.getState().sessionHistoryStatus).toBe('ready');
    expect(store.getState().refreshFailed).toBe(true);
  });

  it('report an error when the first read fails, then recover', async () => {
    chain.docs.testSession = [ended('done', -30)];
    const store = newStore();
    await store.load();
    chain.fail = (q) => (isHistoryRead(q) ? new Error('nope') : undefined);
    await store.loadSessionHistory();
    expect(store.getState().sessionHistoryStatus).toBe('error');
    chain.fail = undefined;
    at(1);
    await store.poll();
    expect(store.getState().sessionHistoryStatus).toBe('ready');
    expect(history(store)).toEqual(['done']);
  });

  it('are still wanted after a reload', async () => {
    chain.docs.testSession = [ended('done', -30)];
    const store = newStore();
    await store.load();
    await store.loadSessionHistory();
    await store.load();
    expect(history(store)).toEqual(['done']);
  });

  it('are ready and empty on a contract without sessions', async () => {
    chain.hasSessions = false;
    const store = newStore();
    await store.load();
    await store.loadSessionHistory();
    expect(store.getState().sessionHistoryStatus).toBe('ready');
    expect(chain.queries.some((q) => q.documentTypeName === 'testSession')).toBe(false);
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

describe('a row refresh that overlaps a full scan', () => {
  const addTier = () =>
    chain.docs.tier.push(fakeDoc('tier3', 'root', { code: 3, name: 'Uncommon' }, 1));
  const appLookupFails = (q: Query) =>
    q.documentTypeName === 'app' ? new Error('no lookup') : undefined;
  const appsOf = (store: ReturnType<typeof newStore>) =>
    Object.fromEntries(store.getState().runs.map((r) => [r.documentId, r.app]));

  /** Start a row refresh and hold its answer, computed now, until released. */
  async function heldRow(store: ReturnType<typeof newStore>, app: string) {
    const gate = deferred();
    let held = false;
    // The row read is the next run query to leave, whichever form it takes.
    chain.gate = (q) => {
      if (held || q.documentTypeName !== 'testRun') return undefined;
      held = true;
      return gate.promise;
    };
    const done = store.refreshTest('A-1', app);
    await vi.waitFor(() => expect(held).toBe(true));
    return () => {
      gate.release();
      return done;
    };
  }

  /** Run an automatic poll into its full scan, then cancel it there. */
  async function cancelledScan(store: ReturnType<typeof newStore>) {
    const gate = deferred();
    const others = chain.gate;
    chain.gate = (q) => (isFullScan(q) ? gate.promise : others?.(q));
    const hidden = new AbortController();
    chain.queries = [];
    const poll = store.poll(hidden.signal);
    await vi.waitFor(() => expect(chain.queries.some(isFullScan)).toBe(true));
    hidden.abort();
    await expect(poll).resolves.toBe('skipped');
    chain.gate = others;
    gate.release();
  }

  it('keeps the row result when the scan is cancelled', async () => {
    const store = newStore();
    await store.load();
    chain.docs.testRun.push(runDoc('new', 'alice', 1));
    at(61);
    const release = await heldRow(store, 'AppX');
    addTier();
    await cancelledScan(store);
    await release();
    expect(appsOf(store)).toEqual({ r0: 'AppX', new: 'AppX' });
  });

  it('keeps the row result when the full scan read from an older block', async () => {
    const store = newStore();
    await store.load();
    chain.docs.testRun.push(runDoc('transient', 'mallory', 0));
    const release = await heldRow(store, 'AppX');
    addTier();
    chain.lag = (q) => (isFullScan(q) ? NOON - 1_000 : undefined);
    await store.reconcile();
    expect(ids(store)).toEqual(['r0']);
    await release();
    expect(ids(store)).toEqual(['r0', 'transient']);
    chain.queries = [];
    await store.poll();
    expect(ownerQueries('mallory')).toHaveLength(1);
  });

  it('never lets a raw code overwrite a name resolved meanwhile', async () => {
    chain.fail = appLookupFails;
    const store = newStore();
    await store.load();
    chain.fail = undefined;
    expect(appsOf(store)).toEqual({ r0: '0' });
    chain.docs.testRun.push(runDoc('unseen', 'mallory', 0));
    const release = await heldRow(store, '0');
    chain.lag = (q) => (isFullScan(q) ? NOON - 1_000 : undefined);
    await store.reconcile();
    expect(appsOf(store)).toEqual({ r0: 'AppX' });
    await release();
    expect(appsOf(store)).toEqual({ r0: 'AppX', unseen: 'AppX' });
  });

  it('keeps reading rows under the shown names when a scan that resolved them is cancelled', async () => {
    chain.fail = appLookupFails;
    const store = newStore();
    await store.load();
    chain.fail = undefined;
    at(61);
    await cancelledScan(store);
    expect(store.getState().cases[0].app).toBe('0');
    chain.docs.testRun.push(runDoc('new', 'alice', 61));
    await store.refreshTest('A-1', '0');
    expect(appsOf(store)).toEqual({ r0: '0', new: '0' });
  });

  it('keeps run names matching the catalog when only the catalog read fails', async () => {
    chain.fail = appLookupFails;
    const store = newStore();
    await store.load();
    chain.fail = (q) => (q.documentTypeName === 'testCase' ? new Error('no catalog') : undefined);
    chain.docs.testRun.push(runDoc('new', 'alice', 0));
    await store.reconcile();
    expect(store.getState().cases[0].app).toBe('0');
    expect(appsOf(store)).toEqual({ r0: '0', new: '0' });
    chain.fail = undefined;
    await store.reconcile();
    expect(store.getState().cases[0].app).toBe('AppX');
    expect(appsOf(store)).toEqual({ r0: 'AppX', new: 'AppX' });
  });

  /** What the page offers and lists for the resolved app. */
  function shown(store: ReturnType<typeof newStore>) {
    const { cases, runs } = store.getState();
    const views = buildViews(cases, runs, { app: 'AppX', network: null, buildRef: null });
    return {
      apps: deriveFilterOptions(cases, runs).apps,
      cases: views.length,
      runs: views[0]?.history.map((r) => r.documentId).sort(),
    };
  }

  it('renames a row result that landed before a lagging scan resolved the names', async () => {
    chain.fail = appLookupFails;
    const store = newStore();
    await store.load();
    chain.fail = undefined;
    chain.docs.testRun.push(runDoc('transient', 'mallory', 0));
    at(61);
    const releaseRow = await heldRow(store, '0');
    // The full scan and the writer reads all come from a block before that run.
    chain.lag = (q) => (isFullScan(q) || isOwnerRead(q) ? NOON - 1_000 : undefined);
    const scan = deferred();
    const others = chain.gate;
    chain.gate = (q) => (isFullScan(q) ? scan.promise : others?.(q));
    chain.queries = [];
    const poll = store.poll();
    await vi.waitFor(() => expect(chain.queries.some(isFullScan)).toBe(true));

    await releaseRow();
    expect(appsOf(store)).toEqual({ r0: '0', transient: '0' });
    scan.release();
    await poll;

    expect(shown(store)).toEqual({ apps: ['AppX'], cases: 1, runs: ['r0', 'transient'] });
    expect(store.getState().historyComplete).toBe(true);
    expect(store.getState().refreshFailed).toBe(false);
  });

  it('renames retained runs when the run scan fails but the catalog arrives', async () => {
    chain.fail = appLookupFails;
    const store = newStore();
    await store.load();
    chain.fail = (q) => (isFullScan(q) ? new Error('no runs') : undefined);
    await store.reconcile();
    expect(store.getState().historyComplete).toBe(false);
    expect(shown(store)).toEqual({ apps: ['AppX'], cases: 1, runs: ['r0'] });
  });

  it('drops a row result of an earlier generation', async () => {
    const store = newStore();
    await store.load();
    chain.docs.testRun.push(runDoc('old-generation', 'alice', 0));
    const release = await heldRow(store, 'AppX');
    chain.docs.testRun.pop();
    await store.load();
    await release();
    expect(ids(store)).toEqual(['r0']);
  });
});
