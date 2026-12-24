// Vectors copied from the dash-qa CLI (qa-contract/test/session-scope.test.mjs),
// so that the dashboard and the CLI apply one set of rules.

import { describe, expect, it } from 'vitest';
import type { TestCase, TestRun, TestSession } from '../sdk/types';
import {
  compareLatest,
  sameBuild,
  scopeTestIds,
  sessionProgress,
  sessionState,
} from './sessions';

const tc = (app: string, testId: string, tier: string, category: string): TestCase => ({
  documentId: `${app}-${testId}`,
  testId,
  title: testId,
  tier,
  layer: null,
  category,
  tags: [],
  implStatus: 'implemented',
  app,
  raw: {},
});

const catalog = [
  tc('0', 'DC-11d', '0', '0'),
  tc('0', 'A', '0', '1'),
  tc('0', 'B', '1', '0'),
  tc('1', 'C', '0', '0'),
];
const active: TestSession = {
  documentId: 'A',
  ownerId: 'o',
  agent: 'one',
  app: '0',
  network: 'mainnet',
  buildRef: 'abcdef0',
  status: 'active',
  ttlMinutes: 10,
  plannedCount: 1,
  heartbeatAt: 1,
};

describe('CLI vectors', () => {
  it('resolves app, tier, category, intersection and explicit ids including code zero', () => {
    const ids = (fields: Partial<TestSession>) =>
      [...scopeTestIds({ ...active, ...fields }, catalog)].sort();
    expect(ids({})).toEqual(['A', 'B', 'DC-11d']);
    expect(ids({ tier: '0' })).toEqual(['A', 'DC-11d']);
    expect(ids({ category: '0' })).toEqual(['B', 'DC-11d']);
    expect(ids({ tier: '0', category: '0' })).toEqual(['DC-11d']);
    expect(ids({ testIds: ['B', 'C'], tier: '0' })).toEqual(['B']);
  });

  it('compares exact builds or hex prefixes of at least seven characters', () => {
    expect(sameBuild('main', 'main')).toBe(true);
    expect(sameBuild('abcdef01', 'abcdef0')).toBe(true);
    expect(sameBuild('abcdef', 'abcdef01')).toBe(false);
    expect(sameBuild('release', 'release1')).toBe(false);
    expect(sameBuild('ABCDEF0', 'abcdef01')).toBe(true);
    expect(sameBuild('dev', 'dev ')).toBe(false);
  });

  it('treats missing times as held and expires at the exact block boundary', () => {
    expect(sessionState(active, 600_000)).toBe('live');
    expect(sessionState(active, 600_001)).toBe('expired');
    expect(sessionState(active, undefined)).toBe('unknown');
    expect(sessionState({ ...active, heartbeatAt: undefined }, 600_001)).toBe('unknown');
  });

  // From the CLI's `show` test (session-cli.test.mjs).
  it('computes distinct in-scope progress, skipping other owners and sessions', () => {
    const session: TestSession = {
      ...active,
      testIds: ['A', 'removed'],
      plannedCount: 2,
      startedAt: 1,
    };
    const run = (n: number, extra: Partial<TestRun> = {}): TestRun => ({
      documentId: `run-${String(n).padStart(3, '0')}`,
      testId: 'A',
      result: 'pass',
      network: 'mainnet',
      app: '0',
      buildRef: 'abcdef0',
      executedAt: n + 1,
      ownerId: 'o',
      sessionId: 'A',
      raw: {},
      ...extra,
    });
    const runs = [
      ...Array.from({ length: 100 }, (_, n) => run(n, { sessionId: 'another' })),
      run(101),
      run(102, { result: 'fail' }),
      run(103, { ownerId: 'someone else' }),
      run(104, { testId: 'B' }),
      run(105, { testId: 'removed' }),
      run(106, { network: 'devnet' }),
    ];
    expect(sessionProgress(session, runs, scopeTestIds(session, catalog))).toEqual({
      planned: 2,
      done: 1,
      pass: 0,
      fail: 1,
      blocked: 0,
      skipped: 0,
      outOfScope: 3,
    });
  });

  it('orders by block time then plain base58 string order', () => {
    const run = (documentId: string, executedAt: number) => ({ documentId, executedAt }) as TestRun;
    expect(compareLatest(run('z', 1), run('A', 2))).toBeLessThan(0);
    expect(compareLatest(run('Z', 1), run('a', 1))).toBeLessThan(0);
  });
});
