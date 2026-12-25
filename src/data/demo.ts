// A small, self-contained demo dataset modelled on the iOS TEST_PLAN.
//
// Loaded when the configured contract id is the literal "demo" (see
// sdk/documents.ts). It lets the deployed site render a representative
// dashboard before the live dash-qa contract is registered, and backs the
// UI tests. The shape matches the normalised model exactly.

import type { TestCase, TestRun, TestSession } from '../sdk/types';

const DAY = 24 * 60 * 60 * 1000;
// Fixed base time so the demo is deterministic (no Date.now() at module load).
const BASE = Date.UTC(2026, 5, 10, 12, 0, 0); // 2026-06-10T12:00:00Z

function tc(
  testId: string,
  title: string,
  tier: string,
  layer: string,
  category: string,
  implStatus: TestCase['implStatus'],
  extra: Partial<TestCase> = {},
): TestCase {
  return {
    documentId: `demo-case-${testId}`,
    testId,
    title,
    tier,
    layer,
    category,
    tags: [],
    implStatus,
    app: 'SwiftExampleApp',
    raw: {},
    ...extra,
  };
}

export const DEMO_CASES: TestCase[] = [
  tc('CORE-01', 'Create wallet (new mnemonic)', 'Essential', 'Core', 'Core', 'implemented', {
    entryPoint: 'CreateWalletView',
    planCommit: 'fe13a1ae',
  }),
  tc('CORE-05', 'Send Core L1 transaction', 'Essential', 'Core', 'Core', 'implemented', {
    description:
      'Send flow (`SendTransactionView`, mode Core→Core) → `ManagedPlatformWallet.sendToAddresses`. '
      + '**Prerequisites:** a wallet from `CORE-01` holding at least 0.01 DASH. '
      + '**Steps & pass:** (1) Enter an address and an amount, then **Send**. Pass: the transaction is '
      + 'broadcast and the balance drops by the amount and the fee. (2) Open the history. Pass: the '
      + 'transaction is the first row. (3) Send more than the balance. Pass: **refused before signing**; '
      + 'nothing is sent (#7644).',
    entryPoint: 'SendTransactionView',
    prerequisites: 'Funded Core wallet with mature UTXOs.',
  }),
  tc('CORE-10', 'Multi-recipient Core send', 'Common', 'Core', 'Core', 'implemented'),
  tc('CORE-11', 'Custom fee on transparent send', 'Uncommon', 'Core', 'Core', 'not-implemented'),
  tc('ID-01', 'Register identity', 'Essential', 'Platform', 'Identity', 'implemented', {
    prerequisites: 'Funded Core wallet for asset-lock funding.',
  }),
  tc('ID-04', 'Identity credit transfer', 'Essential', 'Platform', 'Identity', 'implemented'),
  tc('ID-10', 'Disable identity key', 'Common', 'Platform', 'Identity', 'builder'),
  tc('DPNS-01', 'Register username', 'Essential', 'Platform', 'DPNS', 'implemented'),
  tc('DPNS-05', 'Register contested name', 'Common', 'Platform', 'DPNS', 'implemented'),
  tc('VOTE-01', 'Cast contested-resource vote', 'Thorough', 'Platform', 'Voting', 'builder', {
    prerequisites: 'Masternode / evonode voting key.',
  }),
  tc('TOK-01', 'View token balance', 'Common', 'Platform', 'Token', 'implemented'),
  tc('TOK-08', 'Mint tokens', 'Uncommon', 'Platform', 'Token', 'builder'),
  tc('TOK-16', 'Co-sign group token op', 'Thorough', 'Platform', 'Token', 'sdk-only', {
    tags: ['group', 'multiwallet'],
  }),
  tc('SH-01', 'Shielded pool sync', 'Essential', 'Shielded', 'Shielded', 'implemented'),
  tc('SH-08', 'Shielded withdraw (unshield)', 'Common', 'Shielded', 'Shielded', 'implemented'),
  tc('SH-10', 'Grow anonymity set', 'Thorough', 'Shielded', 'Shielded', 'mock'),
  tc('CORE-08', 'QR scan recipient', 'Manual', 'Core', 'Core', 'implemented', {
    description: 'Needs a real camera — skipped in automation, flagged for manual.',
  }),
  tc('GRP-03', 'Group token transfer', 'Uncommon', 'Platform', 'Token', 'sdk-only', {
    tags: ['group'],
  }),
  tc('SYS-01', 'Query total credits', 'Uncommon', 'Platform', 'System', 'implemented'),
];

let runSeq = 0;
function run(
  testId: string,
  result: TestRun['result'],
  daysAgo: number,
  network: string,
  buildRef: string,
  extra: Partial<TestRun> = {},
): TestRun {
  const executedAt = BASE - daysAgo * DAY;
  runSeq += 1;
  return {
    documentId: `demo-run-${runSeq}`,
    testId,
    result,
    network,
    buildRef,
    executedAt,
    createdAt: executedAt,
    device: 'iPhone 16 Simulator · iOS 18.2',
    app: 'SwiftExampleApp',
    ownerId: '85KjYZLZXA7YZBPyFEjiMaH36xcQpBBZisKGBHF3uKuH',
    raw: {},
    ...extra,
  };
}

const B1 = 'v5.1.3';
const B2 = 'v5.2.0-dev.1';

export const DEMO_RUNS: TestRun[] = [
  // CORE-05: history with a regression then recovery
  run('CORE-05', 'pass', 0.2, 'testnet', B2, {
    txid: '30010050a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071829317f840',
  }),
  run('CORE-05', 'fail', 2, 'testnet', B1, { notes: 'Broadcast timed out before consensus.' }),
  run('CORE-05', 'pass', 5, 'devnet', B1),
  run('CORE-01', 'pass', 0.3, 'testnet', B2),
  run('CORE-01', 'pass', 4, 'testnet', B1),
  run('CORE-10', 'pass', 1, 'testnet', B1, {
    evidenceUrl: 'https://example.org/ci/run/1042',
  }),
  run('ID-01', 'pass', 0.5, 'testnet', B2),
  run('ID-04', 'pass', 0.6, 'testnet', B2),
  run('ID-04', 'blocked', 3, 'devnet', B1, {
    blockerReason: 'No TRANSFER/CRITICAL key present on identity.',
  }),
  run('ID-10', 'skipped', 1, 'testnet', B2, {
    blockerReason: 'Reachable only via the state-transition builder.',
  }),
  run('DPNS-01', 'pass', 0.7, 'testnet', B2),
  run('DPNS-05', 'fail', 0.8, 'testnet', B2, {
    notes: 'Vote poll did not open; contested-name index missing.',
  }),
  run('VOTE-01', 'skipped', 2, 'testnet', B1, {
    blockerReason: 'Requires masternode voting credentials.',
  }),
  run('TOK-01', 'pass', 0.9, 'testnet', B2),
  run('TOK-08', 'blocked', 2, 'devnet', B1, {
    blockerReason: 'Contract permission rule disallows minting for this identity.',
  }),
  run('SH-01', 'pass', 0.4, 'testnet', B2, { evidenceText: 'logs/shielded-sync-2026-06-10.txt' }),
  run('SH-01', 'fail', 6, 'devnet', B1, { notes: 'Note format skew (280→312B) decrypted nothing.' }),
  run('SH-08', 'pass', 1.5, 'testnet', B1),
  run('SH-10', 'skipped', 1.5, 'testnet', B2, { blockerReason: 'Anonymity set too small on testnet.' }),
  run('SYS-01', 'pass', 1.1, 'testnet', B1),
];

export function isDemoContract(contractId: string): boolean {
  return contractId.trim().toLowerCase() === 'demo';
}

// Sessions are claims that expire, so theirs are the only demo times relative
// to now.

const MINUTE = 60_000;
const DEMO_OWNER = '85KjYZLZXA7YZBPyFEjiMaH36xcQpBBZisKGBHF3uKuH';

export const DEMO_ADMINS = new Map([[DEMO_OWNER, 'demo runner']]);

function session(
  documentId: string,
  agent: string,
  startedMinutesAgo: number,
  renewedMinutesAgo: number,
  now: number,
  extra: Pick<TestSession, 'plannedCount'> & Partial<TestSession>,
): TestSession {
  return {
    documentId,
    ownerId: DEMO_OWNER,
    agent,
    app: 'SwiftExampleApp',
    network: 'testnet',
    buildRef: B2,
    status: 'active',
    ttlMinutes: 30,
    startedAt: now - startedMinutesAgo * MINUTE,
    heartbeatAt: now - renewedMinutesAgo * MINUTE,
    ...extra,
  };
}

export function demoSessions(now: number): TestSession[] {
  return [
    session('demo-session-live', 'opus/ios-a', 12, 2, now, {
      category: 'Identity',
      plannedCount: 3,
      currentTestId: 'ID-04',
    }),
    session('demo-session-claim', 'codex/ios-b', 25, 6, now, { tier: 'Common', plannedCount: 5 }),
    session('demo-session-expired', 'manual-tester', 180, 120, now, {
      testIds: ['TOK-08', 'TOK-16'],
      plannedCount: 2,
    }),
  ];
}

function recorded(
  documentId: string,
  sessionId: string | undefined,
  testId: string,
  result: TestRun['result'],
  minutesAgo: number,
  now: number,
  buildRef = B2,
): TestRun {
  const executedAt = now - minutesAgo * MINUTE;
  return {
    documentId,
    sessionId,
    testId,
    result,
    network: 'testnet',
    buildRef,
    app: 'SwiftExampleApp',
    ownerId: DEMO_OWNER,
    executedAt,
    createdAt: executedAt,
    raw: {},
  };
}

/** A repeatable stream of numbers in [0, 1). */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** How long ago each finished demo session started, in days. */
const PAST_SESSION_DAYS = [0.4, 0.9, 1.7, 2.6, 4.2, 6.1, 9, 13, 19, 27, 41, 62, 96, 141];
const PAST_AGENTS = ['opus/ios-a', 'codex/ios-b', 'manual-tester'];

/** Finished sessions over the last months and what they recorded, for the
 *  timeline. The same for every `now`, apart from being placed relative to it. */
function demoPast(now: number): { sessions: TestSession[]; runs: TestRun[] } {
  const next = sequence(7);
  const sessions: TestSession[] = [];
  const runs: TestRun[] = [];
  PAST_SESSION_DAYS.forEach((daysAgo, n) => {
    const id = `demo-session-past-${n + 1}`;
    const startedMinutesAgo = daysAgo * 24 * 60;
    const count = 3 + Math.floor(next() * 5);
    const minutes = count * (4 + Math.floor(next() * 6));
    const tests = Array.from(
      { length: count },
      () => DEMO_CASES[Math.floor(next() * DEMO_CASES.length)].testId,
    );
    const abandoned = n % 5 === 3;
    sessions.push(
      session(id, PAST_AGENTS[n % PAST_AGENTS.length], startedMinutesAgo, startedMinutesAgo - minutes, now, {
        status: abandoned ? 'abandoned' : 'completed',
        buildRef: daysAgo > 30 ? B1 : B2,
        testIds: [...new Set(tests)],
        plannedCount: new Set(tests).size,
        note: abandoned ? 'Stopped early: the simulator lost its network.' : undefined,
      }),
    );
    tests.forEach((testId, i) => {
      const roll = next();
      const result = roll < 0.74 ? 'pass' : roll < 0.87 ? 'fail' : roll < 0.95 ? 'blocked' : 'skipped';
      const minutesAgo = startedMinutesAgo - ((i + 1) * minutes) / (count + 1);
      runs.push(
        recorded(`${id}-run-${i + 1}`, id, testId, result, minutesAgo, now, daysAgo > 30 ? B1 : B2),
      );
    });
  });
  return { sessions, runs };
}

/** Sessions that have ended, newest first. */
export function demoPastSessions(now: number): TestSession[] {
  return demoPast(now).sessions;
}

/** The fixed demo runs, plus the ones the demo sessions have recorded. */
export function demoRuns(now: number): TestRun[] {
  return [
    ...DEMO_RUNS,
    recorded('demo-session-run-1', 'demo-session-live', 'ID-01', 'pass', 8, now),
    recorded('demo-session-run-2', 'demo-session-claim', 'CORE-10', 'pass', 18, now),
    recorded('demo-session-run-3', 'demo-session-claim', 'DPNS-05', 'fail', 9, now),
    ...demoPast(now).runs,
  ];
}
