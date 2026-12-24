import { describe, expect, it } from 'vitest';
import type { TestCase, TestRun, TestSession } from '../sdk/types';
import {
  buildClaims,
  orderSessions,
  scopeLabel,
  scopeTestIds,
  sessionExpiresAt,
  sessionProgress,
  sessionState,
  testKey,
  type ClaimContext,
} from './sessions';

const T0 = 1_800_000_000_000;
const MIN = 60_000;

function tc(testId: string, extra: Partial<TestCase> = {}): TestCase {
  return {
    documentId: `${extra.app ?? 'AppX'}-${testId}`,
    testId,
    title: testId,
    tier: 'Essential',
    layer: null,
    category: 'Core',
    tags: [],
    implStatus: 'implemented',
    app: 'AppX',
    raw: {},
    ...extra,
  };
}

function session(extra: Partial<TestSession> = {}): TestSession {
  return {
    documentId: 's1',
    ownerId: 'owner',
    agent: 'agent-a',
    app: 'AppX',
    network: 'testnet',
    buildRef: 'b1',
    status: 'active',
    ttlMinutes: 30,
    plannedCount: 3,
    startedAt: T0,
    heartbeatAt: T0,
    ...extra,
  };
}

function run(documentId: string, testId: string, extra: Partial<TestRun> = {}): TestRun {
  return {
    documentId,
    testId,
    result: 'pass',
    network: 'testnet',
    app: 'AppX',
    buildRef: 'b1',
    executedAt: T0 + MIN,
    createdAt: T0 + MIN,
    ownerId: 'owner',
    sessionId: 's1',
    raw: {},
    ...extra,
  };
}

const CASES = [
  tc('A-1'),
  tc('A-2', { tier: 'Common' }),
  tc('A-3', { category: 'Identity' }),
  tc('DC-11d', { tier: 'Common', category: 'Identity' }),
  tc('A-1', { app: 'AppY' }),
];

const context = (extra: Partial<ClaimContext> = {}): ClaimContext => ({
  now: T0 + MIN,
  network: null,
  buildRef: null,
  runsLoaded: () => true,
  ...extra,
});

describe('lease', () => {
  const s = session();
  const expiry = T0 + 30 * MIN;

  it('is live until, and expired from, the expiry instant', () => {
    expect(sessionExpiresAt(s)).toBe(expiry);
    expect(sessionState(s, expiry - 1)).toBe('live');
    expect(sessionState(s, expiry)).toBe('expired');
    expect(sessionState(s, expiry + 1)).toBe('expired');
  });

  it.each([
    ['no heartbeat', { heartbeatAt: undefined }, expiry],
    ['no ttl', { ttlMinutes: undefined }, expiry],
    ['a heartbeat that is not a number', { heartbeatAt: Number.NaN }, expiry],
    ['no block time', {}, undefined],
    ['a block time that is not a number', {}, Number.NaN],
  ])('is unknown with %s', (_name, extra, now) => {
    expect(sessionState(session(extra), now)).toBe('unknown');
  });

  it('counts an unknown lease as held: it keeps its claim and is listed with the live ones', () => {
    const unknown = session({ documentId: 'u', heartbeatAt: undefined, currentTestId: 'A-1' });
    const claims = buildClaims([unknown], [], CASES, context({ now: T0 + 999 * MIN }));
    expect(claims.get(testKey('AppX', 'A-1'))?.map((c) => c.kind)).toEqual(['progress']);
    const expired = session({ documentId: 'e', startedAt: T0 - 100 * MIN, heartbeatAt: T0 - 90 * MIN });
    expect(orderSessions([expired, unknown], T0).map((s) => s.documentId)).toEqual(['u', 'e']);
  });

  it('reports a finished session by its status', () => {
    expect(sessionState(session({ status: 'completed' }), T0)).toBe('completed');
    expect(sessionState(session({ status: 'abandoned' }), T0)).toBe('abandoned');
  });
});

describe('scope', () => {
  const ids = (extra: Partial<TestSession>) => [...scopeTestIds(session(extra), CASES)].sort();

  it('covers the whole app, a tier, a category, or their intersection', () => {
    expect(ids({})).toEqual(['A-1', 'A-2', 'A-3', 'DC-11d']);
    expect(ids({ tier: 'Common' })).toEqual(['A-2', 'DC-11d']);
    expect(ids({ category: 'Identity' })).toEqual(['A-3', 'DC-11d']);
    expect(ids({ tier: 'Common', category: 'Identity' })).toEqual(['DC-11d']);
  });

  it('lets an explicit list win over tier and category', () => {
    expect(ids({ testIds: ['A-1', 'dc-11d', 'GONE-1'], tier: 'Common' })).toEqual(['A-1']);
  });

  it('is named in plain words', () => {
    expect(scopeLabel(session())).toBe('Whole app');
    expect(scopeLabel(session({ tier: 'Essential' }))).toBe('Essential');
    expect(scopeLabel(session({ tier: 'Essential', category: 'Identity' }))).toBe('Essential · Identity');
    expect(scopeLabel(session({ testIds: ['A-1'], tier: 'Common' }))).toBe('1 test');
    expect(scopeLabel(session({ testIds: ['A-1', 'A-2'] }))).toBe('2 tests');
  });
});

describe('sessionProgress', () => {
  const s = session();
  const scope = scopeTestIds(s, CASES);

  it('counts each test once, by its latest run', () => {
    const progress = sessionProgress(
      s,
      [
        run('r1', 'A-1', { result: 'fail' }),
        run('r2', 'A-1', { result: 'pass', createdAt: T0 + 2 * MIN, executedAt: T0 + 2 * MIN }),
        run('r3', 'A-2', { result: 'blocked' }),
        run('r4', 'A-3', { result: 'skipped' }),
      ],
      scope,
    );
    expect(progress).toEqual({ planned: 3, done: 3, pass: 1, fail: 0, blocked: 1, skipped: 1, outOfScope: 0 });
  });

  it('breaks equal times by the larger id', () => {
    const runs = [run('b', 'A-1', { result: 'fail' }), run('a', 'A-1', { result: 'pass' })];
    expect(sessionProgress(s, runs, scope)).toMatchObject({ done: 1, fail: 1, pass: 0 });
  });

  it('ignores another owner using the same session id, and other sessions', () => {
    const runs = [
      run('r1', 'A-1', { ownerId: 'intruder' }),
      run('r2', 'A-2', { sessionId: 's2' }),
      run('r3', 'A-3', { sessionId: undefined }),
    ];
    expect(sessionProgress(s, runs, scope)).toMatchObject({ done: 0, outOfScope: 0 });
  });

  it('reports unrelated runs as out of scope, not done', () => {
    const narrow = session({ testIds: ['A-1'] });
    const runs = [
      run('r1', 'A-2'),
      run('r2', 'A-1', { app: 'AppY' }),
      run('r3', 'A-1', { network: 'devnet' }),
      run('r4', 'A-1', { buildRef: 'b2' }),
    ];
    expect(sessionProgress(narrow, runs, scopeTestIds(narrow, CASES))).toMatchObject({
      done: 0,
      pass: 0,
      outOfScope: 4,
    });
  });

  it('shows the real numbers when the catalog grew past the plan', () => {
    const small = session({ plannedCount: 1 });
    const runs = [run('r1', 'A-1'), run('r2', 'A-2'), run('r3', 'REMOVED')];
    expect(sessionProgress(small, runs, scopeTestIds(small, CASES))).toMatchObject({
      planned: 1,
      done: 2,
      outOfScope: 1,
    });
  });
});

describe('runs older than the session', () => {
  const s = session();
  const scope = scopeTestIds(s, CASES);
  const at = (documentId: string, testId: string, createdAt: number, extra: Partial<TestRun> = {}) =>
    run(documentId, testId, { createdAt, executedAt: createdAt, ...extra });

  it('count from the creation instant on, and not before it', () => {
    expect(sessionProgress(s, [at('r1', 'A-1', T0 - 1)], scope)).toMatchObject({ done: 0, pass: 0 });
    expect(sessionProgress(s, [at('r1', 'A-1', T0)], scope)).toMatchObject({ done: 1, pass: 1 });
  });

  it('are not reported as out of scope either', () => {
    const runs = [at('r1', 'A-1', T0 - 1, { buildRef: 'other' })];
    expect(sessionProgress(s, runs, scope).outOfScope).toBe(0);
  });

  it('do not suppress a claim', () => {
    const claims = buildClaims([s], [at('r1', 'A-1', T0 - 1)], CASES, context());
    expect(claims.get(testKey('AppX', 'A-1'))).toHaveLength(1);
  });
});

describe('the build filter', () => {
  const claimsFor = (buildRef: string, filter: string) =>
    buildClaims([session({ buildRef })], [], CASES, context({ buildRef: filter })).size;

  it('matches claims on equivalent hex builds', () => {
    expect(claimsFor('abcdef01', 'abcdef0')).toBeGreaterThan(0);
    expect(claimsFor('ABCDEF0', 'abcdef01')).toBeGreaterThan(0);
    expect(claimsFor('abcdef', 'abcdef01')).toBe(0);
    expect(claimsFor('dev', 'dev ')).toBe(0);
  });

  it('still credits a run only on the exact build', () => {
    const s = session({ buildRef: 'abcdef01' });
    const progress = sessionProgress(s, [run('r1', 'A-1', { buildRef: 'abcdef0' })], scopeTestIds(s, CASES));
    expect(progress).toMatchObject({ done: 0, outOfScope: 1 });
  });
});

describe('buildClaims', () => {
  const kinds = (claims: ReturnType<typeof buildClaims>, app: string, testId: string) =>
    claims.get(testKey(app, testId))?.map((c) => `${c.kind}:${c.session.documentId}`);

  it('keys a test by app and id, so apps sharing an id stay apart', () => {
    const claims = buildClaims([session({ currentTestId: 'A-1' })], [], CASES, context());
    expect(kinds(claims, 'AppX', 'A-1')).toEqual(['progress:s1']);
    expect(kinds(claims, 'AppY', 'A-1')).toBeUndefined();
    expect(kinds(claims, 'AppX', 'A-2')).toEqual(['claimed:s1']);
  });

  it('drops the claim once run, but keeps "in progress" on a repeat', () => {
    const runs = [run('r1', 'A-1'), run('r2', 'A-2')];
    const claims = buildClaims([session({ currentTestId: 'A-1' })], runs, CASES, context());
    expect(kinds(claims, 'AppX', 'A-1')).toEqual(['progress:s1']);
    expect(kinds(claims, 'AppX', 'A-2')).toBeUndefined();
  });

  it('claims nothing once expired or finished', () => {
    for (const s of [session({ currentTestId: 'A-1' })]) {
      expect(buildClaims([s], [], CASES, context({ now: T0 + 30 * MIN })).size).toBe(0);
    }
    expect(buildClaims([session({ status: 'completed' })], [], CASES, context()).size).toBe(0);
  });

  it('lists "in progress" before "claimed", then the oldest, across builds', () => {
    const sessions = [
      session({ documentId: 'young', startedAt: T0 + 10, buildRef: 'b2', currentTestId: 'A-1' }),
      session({ documentId: 'old', startedAt: T0 - 10 }),
      session({ documentId: 'mid', startedAt: T0, buildRef: 'b3' }),
    ];
    const claims = buildClaims(sessions, [], CASES, context());
    expect(kinds(claims, 'AppX', 'A-1')).toEqual(['progress:young', 'claimed:old', 'claimed:mid']);
    expect(kinds(claims, 'AppX', 'A-2')).toEqual(['claimed:old', 'claimed:mid', 'claimed:young']);
  });

  it('respects the network and build filters', () => {
    const sessions = [session(), session({ documentId: 's2', buildRef: 'b2', network: 'devnet' })];
    expect(kinds(buildClaims(sessions, [], CASES, context({ buildRef: 'b2' })), 'AppX', 'A-1')).toEqual([
      'claimed:s2',
    ]);
    expect(kinds(buildClaims(sessions, [], CASES, context({ network: 'testnet' })), 'AppX', 'A-1')).toEqual([
      'claimed:s1',
    ]);
  });

  it('shows only "in progress" while a session\'s runs are not loaded', () => {
    const claims = buildClaims(
      [session({ currentTestId: 'A-1' })],
      [],
      CASES,
      context({ runsLoaded: () => false }),
    );
    expect(kinds(claims, 'AppX', 'A-1')).toEqual(['progress:s1']);
    expect(claims.size).toBe(1);
  });
});

describe('orderSessions', () => {
  it('lists live sessions by start time, then expired ones', () => {
    const sessions = [
      session({ documentId: 'expired', startedAt: T0 - 100 * MIN, heartbeatAt: T0 - 90 * MIN }),
      session({ documentId: 'late', startedAt: T0 + 5 }),
      session({ documentId: 'early', startedAt: T0 - 5 }),
      session({ documentId: 'finished', status: 'completed' }),
    ];
    expect(orderSessions(sessions, T0 + MIN).map((s) => s.documentId)).toEqual(['early', 'late', 'expired']);
  });
});
