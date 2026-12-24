// State derived from test sessions and runs. The scope, expiry, matching and
// "latest" rules are the ones the dash-qa CLI applies.

import type { TestCase, TestRun, TestSession } from '../sdk/types';

export const STALE_CHAIN_MS = 10 * 60_000;

export type SessionState = 'live' | 'expired' | 'completed' | 'abandoned';

export interface SessionProgress {
  planned: number;
  done: number;
  pass: number;
  fail: number;
  blocked: number;
  skipped: number;
  outOfScope: number;
}

export interface Claim {
  kind: 'progress' | 'claimed';
  session: TestSession;
}

export interface ClaimContext {
  /** Block time of the sessions read. */
  now: number | undefined;
  network: string | null;
  buildRef: string | null;
  /** Whether a session's runs are fully loaded. */
  runsLoaded: (session: TestSession) => boolean;
}

/** A test is the pair (app, testId): ids repeat across apps. */
export function testKey(app: string | undefined, testId: string): string {
  return `${app ?? ''}\u0000${testId}`;
}

/** Ascending "latest" order: `$createdAt`, then `$id` compared as base58 strings. */
export function compareLatest(a: TestRun, b: TestRun): number {
  return a.executedAt - b.executedAt || compareIds(a.documentId, b.documentId);
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Undefined when the lease state is unknown. */
export function sessionExpiresAt(session: TestSession): number | undefined {
  const { heartbeatAt, ttlMinutes } = session;
  if (heartbeatAt === undefined || ttlMinutes === undefined) return undefined;
  return heartbeatAt + ttlMinutes * 60_000;
}

/** `now` is block time. An unknown lease state counts as held, never as free. */
export function sessionState(session: TestSession, now: number | undefined): SessionState {
  if (session.status !== 'active') return session.status;
  const expiresAt = sessionExpiresAt(session);
  if (expiresAt === undefined || now === undefined) return 'live';
  return now < expiresAt ? 'live' : 'expired';
}

/** Catalog test ids a session covers. An explicit list wins over tier/category. */
export function scopeTestIds(session: TestSession, cases: TestCase[]): Set<string> {
  const listed = session.testIds ? new Set(session.testIds) : null;
  const ids = new Set<string>();
  for (const c of cases) {
    if (c.app !== session.app) continue;
    const covered = listed
      ? listed.has(c.testId)
      : (session.tier === undefined || c.tier === session.tier) &&
        (session.category === undefined || c.category === session.category);
    if (covered) ids.add(c.testId);
  }
  return ids;
}

export function scopeLabel(session: TestSession): string {
  if (session.testIds) {
    const n = session.testIds.length;
    return `${n} test${n === 1 ? '' : 's'}`;
  }
  const filters = [session.tier, session.category].filter((x) => x !== undefined);
  return filters.length > 0 ? filters.join(' · ') : 'Whole app';
}

/** Runs that carry this session's id and were signed by its owner. */
function recordedRuns(session: TestSession, runs: TestRun[]): TestRun[] {
  return runs.filter((r) => r.sessionId === session.documentId && r.ownerId === session.ownerId);
}

function countsFor(session: TestSession, run: TestRun, scope: Set<string>): boolean {
  return (
    run.app === session.app &&
    run.network === session.network &&
    run.buildRef === session.buildRef &&
    scope.has(run.testId)
  );
}

/** Latest run per test among those that count toward the session. */
function latestInSession(
  session: TestSession,
  runs: TestRun[],
  scope: Set<string>,
): { latest: Map<string, TestRun>; outOfScope: number } {
  const latest = new Map<string, TestRun>();
  let outOfScope = 0;
  for (const run of recordedRuns(session, runs)) {
    if (!countsFor(session, run, scope)) {
      outOfScope += 1;
      continue;
    }
    const best = latest.get(run.testId);
    if (!best || compareLatest(run, best) > 0) latest.set(run.testId, run);
  }
  return { latest, outOfScope };
}

export function sessionProgress(
  session: TestSession,
  runs: TestRun[],
  scope: Set<string>,
): SessionProgress {
  const { latest, outOfScope } = latestInSession(session, runs, scope);
  const progress: SessionProgress = {
    planned: session.plannedCount,
    done: latest.size,
    pass: 0,
    fail: 0,
    blocked: 0,
    skipped: 0,
    outOfScope,
  };
  for (const run of latest.values()) {
    if (run.result !== 'unknown') progress[run.result] += 1;
  }
  return progress;
}

function byStart(a: TestSession, b: TestSession): number {
  return (a.startedAt ?? 0) - (b.startedAt ?? 0) || compareIds(a.documentId, b.documentId);
}

/**
 * What live sessions claim, per (app, testId): "in progress" for the current
 * test, "claimed" for a test in scope with no run in that session yet. Each
 * list is ordered "in progress" first, then oldest.
 */
export function buildClaims(
  sessions: TestSession[],
  runs: TestRun[],
  cases: TestCase[],
  context: ClaimContext,
): Map<string, Claim[]> {
  const claims = new Map<string, Claim[]>();
  const add = (testId: string, claim: Claim) => {
    const key = testKey(claim.session.app, testId);
    const list = claims.get(key);
    if (list) list.push(claim);
    else claims.set(key, [claim]);
  };

  for (const session of sessions) {
    if (sessionState(session, context.now) !== 'live') continue;
    if (context.network && session.network !== context.network) continue;
    if (context.buildRef && session.buildRef !== context.buildRef) continue;

    const current = session.currentTestId;
    if (current !== undefined) add(current, { kind: 'progress', session });
    // Without the session's runs we cannot tell which tests are already done.
    if (!context.runsLoaded(session)) continue;
    const scope = scopeTestIds(session, cases);
    const { latest } = latestInSession(session, runs, scope);
    for (const testId of scope) {
      if (testId !== current && !latest.has(testId)) add(testId, { kind: 'claimed', session });
    }
  }

  const rank = (c: Claim) => (c.kind === 'progress' ? 0 : 1);
  for (const list of claims.values()) {
    list.sort((a, b) => rank(a) - rank(b) || byStart(a.session, b.session));
  }
  return claims;
}

/** Active sessions for display: live by start time, then expired ones. */
export function orderSessions(sessions: TestSession[], now: number | undefined): TestSession[] {
  const rank = (s: TestSession) => (sessionState(s, now) === 'live' ? 0 : 1);
  return sessions
    .filter((s) => s.status === 'active')
    .sort((a, b) => rank(a) - rank(b) || byStart(a, b));
}
