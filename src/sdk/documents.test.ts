import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG, createFakeChain, fakeDoc } from '../test/fakeChain';
import {
  fetchAdmins,
  fetchLookups,
  fetchRunsByOwner,
  fetchRunsForTest,
  resolveOwnerNames,
  fetchSessionHistory,
  fetchSessions,
  fetchTestCases,
  scanTestRuns,
  supportsSessions,
} from './documents';

let chain = createFakeChain(0);
vi.mock('./client', () => ({ getConnectedSdk: async () => chain.sdk }));
// The budget has its own tests; here it would only slow the large scans down.
vi.mock('./pacer', () => ({ gatewayPacer: { admit: async (s?: AbortSignal) => s?.throwIfAborted() } }));

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const runDoc = (id: string, owner: string, at: number) =>
  fakeDoc(id, owner, { testId: 'A', app: 0, result: 'pass', network: 1, buildRef: 'b' }, at);
const sessionDoc = (id: string, updatedAt: number, status = 'active') =>
  fakeDoc(
    id,
    'o',
    { agent: 'a', app: 0, network: 1, buildRef: 'b', status, ttlMinutes: 30, plannedCount: 1 },
    updatedAt,
  );

beforeEach(() => {
  chain = createFakeChain(NOW);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

describe('full scans have no cap', () => {
  it('loads more than 5,000 test cases', async () => {
    chain.docs.testCase = Array.from({ length: 5_001 }, (_, i) =>
      fakeDoc(`c${String(i).padStart(6, '0')}`, 'o', { testId: `T-${i}` }, 1),
    );
    expect(await fetchTestCases(CONFIG)).toHaveLength(5_001);
  });

  it('reaches run row 20,001 and marks the scan complete', async () => {
    chain.docs.testRun = Array.from({ length: 20_000 }, (_, i) =>
      runDoc(`r${String(i).padStart(6, '0')}`, 'o', i + 1),
    );
    chain.docs.testRun.push(runDoc('zzz', 'stranger', 5));
    const scan = await scanTestRuns(CONFIG);
    expect(scan.runs).toHaveLength(20_001);
    expect(scan.runs.some((r) => r.documentId === 'zzz')).toBe(true);
    expect(scan.complete).toBe(true);
    expect(scan.provenAt).toBe(NOW);
  });

  it('keeps the pages that arrived and reports the scan incomplete', async () => {
    chain.docs.testRun = Array.from({ length: 150 }, (_, i) => runDoc(`r${1000 + i}`, 'o', i + 1));
    chain.fail = (q) => (q.startAfter ? new Error('page 2 failed') : undefined);
    const scan = await scanTestRuns(CONFIG);
    expect(scan.runs).toHaveLength(100);
    expect(scan.complete).toBe(false);
  });
});

describe('unusable proofs', () => {
  const noTime = () => ({ timeMs: undefined as never });

  it('fails a writer read whose proof has no block time', async () => {
    chain.docs.testRun = [runDoc('a', 'o', 100)];
    chain.proof = noTime;
    await expect(fetchRunsByOwner(CONFIG, 'o', 0)).rejects.toThrow(/block time/i);
  });

  it('fails a session read whose proof has no block time', async () => {
    chain.proof = noTime;
    await expect(fetchSessions(CONFIG)).rejects.toThrow(/block time/i);
  });

  it('fails a session read whose proof has no height', async () => {
    chain.proof = () => ({ height: undefined as never });
    await expect(fetchSessions(CONFIG)).rejects.toThrow(/height/i);
  });

  it('returns the height a session read was made at', async () => {
    expect((await fetchSessions(CONFIG)).height).toBe(100n);
  });
});

describe('cancellation', () => {
  it('does not fall back to a full scan when a row read is aborted', async () => {
    chain.docs.testRun = [runDoc('a', 'o', 1)];
    const lookups = { app: new Map([['0', 'AppX']]), tier: new Map(), category: new Map() };
    const controller = new AbortController();
    chain.gate = () => {
      controller.abort();
      return undefined;
    };
    await expect(
      fetchRunsForTest(CONFIG, 'A', lookups, 'AppX', { signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
    expect(chain.queries).toHaveLength(1);
  });

  it('does not turn an aborted lookup into an empty one', async () => {
    await expect(fetchLookups(CONFIG, { signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
    expect(chain.queries).toHaveLength(0);
  });

  it('stops name lookups that are aborted', async () => {
    const read = { signal: AbortSignal.abort() };
    await expect(resolveOwnerNames(CONFIG, ['a', 'b'], read)).rejects.toThrow(/abort/i);
    expect(chain.dispatched).toHaveLength(0);
  });
});

describe('a request that never settles', () => {
  it('does not stall a scan: the page is asked for again', async () => {
    vi.useRealTimers(); // only Date was faked so far; fake the timeouts too
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    chain.docs.testRun = [runDoc('a', 'o', 1)];
    let hung = false;
    chain.gate = () => {
      if (hung) return undefined;
      hung = true;
      return new Promise<void>(() => {});
    };
    const scan = scanTestRuns(CONFIG);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await scan).runs).toHaveLength(1);
    expect(chain.queries).toHaveLength(2);
    vi.useRealTimers();
  });
});

describe('fetchRunsByOwner', () => {
  it('reads one writer from an inclusive bound, oldest first', async () => {
    chain.docs.testRun = [runDoc('a', 'o', 99), runDoc('b', 'o', 100), runDoc('c', 'other', 200)];
    const result = await fetchRunsByOwner(CONFIG, 'o', 100);
    expect(result.runs.map((r) => r.documentId)).toEqual(['b']);
    expect(result.provenAt).toBe(NOW);
    expect(chain.queries[0]).toMatchObject({
      where: [
        ['$ownerId', '==', 'o'],
        ['$createdAt', '>=', 100],
      ],
      orderBy: [['$createdAt', 'asc']],
    });
  });

  it('fails as a whole when a page fails', async () => {
    chain.docs.testRun = Array.from({ length: 150 }, (_, i) => runDoc(`r${1000 + i}`, 'o', i + 1));
    chain.fail = (q) => (q.startAfter ? new Error('page 2 failed') : undefined);
    await expect(fetchRunsByOwner(CONFIG, 'o', 0)).rejects.toThrow('page 2 failed');
  });
});

describe('fetchSessions', () => {
  it('reads active sessions of the last 24 hours with the block time', async () => {
    chain.docs.testSession = [
      sessionDoc('old', NOW - 25 * HOUR),
      sessionDoc('expired', NOW - 2 * HOUR),
      sessionDoc('live', NOW - 1_000),
      sessionDoc('done', NOW - 1_000, 'completed'),
    ];
    const read = await fetchSessions(CONFIG);
    expect(read.sessions.map((s) => s.documentId)).toEqual(['expired', 'live']);
    expect(read.chainNow).toBe(NOW);
    expect(chain.queries[0]).toMatchObject({
      documentTypeName: 'testSession',
      where: [
        ['status', '==', 'active'],
        ['$updatedAt', '>', NOW - 24 * HOUR],
      ],
      orderBy: [['$updatedAt', 'asc']],
    });
  });

  it('restarts when pages come from different heights', async () => {
    chain.docs.testSession = Array.from({ length: 120 }, (_, i) => sessionDoc(`s${1000 + i}`, NOW - 1));
    let moved = false;
    chain.gate = () => {
      if (!moved) {
        moved = true;
        chain.height += 1;
      }
      return undefined;
    };
    expect((await fetchSessions(CONFIG)).sessions).toHaveLength(120);
    expect(chain.queries.filter((q) => !q.startAfter)).toHaveLength(2);
  });
});

describe('fetchSessionHistory', () => {
  it('reads sessions of every status written since the given time', async () => {
    chain.docs.testSession = [
      sessionDoc('old', NOW - 50 * HOUR, 'completed'),
      sessionDoc('done', NOW - 30 * HOUR, 'completed'),
      sessionDoc('dropped', NOW - 20 * HOUR, 'abandoned'),
      sessionDoc('expired', NOW - 26 * HOUR),
      sessionDoc('live', NOW - 1_000),
    ];
    const sessions = await fetchSessionHistory(CONFIG, NOW - 48 * HOUR);
    expect(sessions.map((s) => s.documentId).sort()).toEqual(['done', 'dropped', 'expired', 'live']);
    expect(chain.queries.map((q) => q.where)).toEqual(
      ['active', 'completed', 'abandoned'].map((status) => [
        ['status', '==', status],
        ['$updatedAt', '>', NOW - 48 * HOUR],
      ]),
    );
  });

  it('reads past the first page of one status', async () => {
    chain.docs.testSession = Array.from({ length: 130 }, (_, i) =>
      sessionDoc(`s${1000 + i}`, NOW - HOUR, 'completed'),
    );
    expect(await fetchSessionHistory(CONFIG, 0)).toHaveLength(130);
  });

  it('fails as a whole when one status cannot be read', async () => {
    chain.docs.testSession = [sessionDoc('done', NOW - HOUR, 'completed')];
    chain.fail = (q) => (q.where?.[0][2] === 'abandoned' ? new Error('nope') : undefined);
    await expect(fetchSessionHistory(CONFIG, 0)).rejects.toThrow('nope');
  });
});

describe('supportsSessions', () => {
  it('follows the fetched contract', async () => {
    expect(await supportsSessions(CONFIG)).toBe(true);
    chain.hasSessions = false;
    expect(await supportsSessions(CONFIG)).toBe(false);
  });
});

describe('fetchAdmins', () => {
  it('maps identities to labels', async () => {
    chain.docs.admin = [fakeDoc('1', 'o', { identity: 'id-a', label: 'contract owner' }, 1)];
    expect(await fetchAdmins(CONFIG)).toEqual(new Map([['id-a', 'contract owner']]));
  });
});
