// The dashboard's loaded data and the rules for keeping it current. Framework
// free; useQaData binds it to React.

import type { RunScan, SessionRead, OwnerRuns } from '../sdk/documents';
import { toError } from '../sdk/errors';
import type { Lookups, TestCase, TestRun, TestSession } from '../sdk/types';
import { emptyLookups } from '../sdk/types';
import { runApp } from '../sdk/normalize';
import { mergeRuns } from './compute';
import { LONGEST_RANGE_MS } from './timeline';

export const RECONCILE_INTERVAL_MS = 60 * 60_000;
export const ADMIN_RELOAD_MS = 5 * 60_000;
export const HISTORY_RELOAD_MS = 5 * 60_000;

/** Every read takes the signal of the generation asking, and ends with it. */
export interface QaSource {
  fetchLookups: (signal: AbortSignal) => Promise<Lookups>;
  fetchCases: (lookups: Lookups, signal: AbortSignal) => Promise<TestCase[]>;
  fetchAllRuns: (lookups: Lookups, signal: AbortSignal) => Promise<RunScan>;
  fetchRunsByOwner: (
    owner: string,
    from: number,
    lookups: Lookups,
    signal: AbortSignal,
  ) => Promise<OwnerRuns>;
  fetchRunsForTest: (
    testId: string,
    lookups: Lookups,
    app: string | undefined,
    signal: AbortSignal,
  ) => Promise<TestRun[]>;
  supportsSessions: (signal: AbortSignal) => Promise<boolean>;
  fetchSessions: (lookups: Lookups, signal: AbortSignal) => Promise<SessionRead>;
  fetchSessionHistory: (
    since: number,
    lookups: Lookups,
    signal: AbortSignal,
  ) => Promise<TestSession[]>;
  fetchAdmins: (signal: AbortSignal) => Promise<Map<string, string>>;
}

export interface Coverage {
  /** Everything the writer recorded between `from` and `watermark` is loaded. */
  from: number;
  watermark: number;
  /** A per-writer read has succeeded at least once. */
  fetched: boolean;
}

export interface QaState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: Error | null;
  cases: TestCase[];
  runs: TestRun[];
  historyComplete: boolean;
  /** Null until the contract has been read. */
  sessionsSupported: boolean | null;
  sessions: TestSession[];
  /** Block time of the sessions read shown. */
  chainNow: number | undefined;
  admins: Map<string, string>;
  coverage: Map<string, Coverage>;
  /** Sessions of every status over the longest period the timeline shows.
   *  Read only once the timeline has asked for them. */
  sessionHistory: TestSession[];
  sessionHistoryStatus: 'idle' | 'loading' | 'ready' | 'error';
  /** Device time of the last fully successful load or poll. */
  updatedAt: number | undefined;
  refreshFailed: boolean;
}

export interface QaStore {
  getState: () => QaState;
  subscribe: (listener: () => void) => () => void;
  load: () => Promise<void>;
  /** An automatic poll passes `cancel`; once it aborts, the poll reads nothing
   *  more and resolves to 'skipped'. */
  poll: (cancel?: AbortSignal) => Promise<void | 'skipped'>;
  /** The list of admins changed: the next poll reads it, whatever its age. */
  adminsChanged: () => void;
  /** Full scan of all runs and the catalog; resolves to the number of new runs. */
  reconcile: () => Promise<number>;
  refreshTest: (testId: string, app?: string) => Promise<void>;
  /** Start reading past sessions, and keep them current from then on. */
  loadSessionHistory: () => Promise<void>;
  dispose: () => void;
}

/**
 * True when a session's runs have been read all the way from its creation to
 * `upTo`, the block time of the sessions read that shows it.
 */
export function runsLoaded(
  coverage: Map<string, Coverage>,
  session: TestSession,
  upTo: number | undefined,
): boolean {
  const writer = coverage.get(session.ownerId);
  return (
    !!writer?.fetched &&
    session.startedAt !== undefined &&
    upTo !== undefined &&
    writer.from <= session.startedAt &&
    writer.watermark >= upTo
  );
}

/** Block time up to which every known writer's runs, and the sessions, have
 *  been read: what was written later may not be shown yet. */
export function readThrough({ coverage, sessionsSupported, chainNow }: QaState): number {
  const times = [...coverage.values()].map((writer) => writer.watermark);
  if (sessionsSupported) times.push(chainNow ?? 0);
  return times.length > 0 ? Math.min(...times) : 0;
}

const INITIAL: QaState = {
  status: 'idle',
  error: null,
  cases: [],
  runs: [],
  historyComplete: true,
  sessionsSupported: null,
  sessions: [],
  chainNow: undefined,
  admins: new Map(),
  coverage: new Map(),
  sessionHistory: [],
  sessionHistoryStatus: 'idle',
  updatedAt: undefined,
  refreshFailed: false,
};

/** Keep every code already known, so a failed lookup read cannot lose names. */
function mergeLookups(prev: Lookups, next: Lookups): Lookups {
  const merge = (a: Map<string, string>, b: Map<string, string>) => new Map([...a, ...b]);
  return {
    tier: merge(prev.tier, next.tier),
    category: merge(prev.category, next.category),
    app: merge(prev.app, next.app),
  };
}

export function createQaStore(source: QaSource, now: () => number = Date.now): QaStore {
  let state = INITIAL;
  const listeners = new Set<() => void>();

  // Every load starts a new generation, named by its abort signal. Ending a
  // generation stops its reads, and whatever still answers is dropped.
  let lifetime = new AbortController();
  let lookups = emptyLookups();
  /** Block time the first full run scan is complete up to. */
  let firstScanAt = 0;
  let lastScanAt = 0;
  let scanFailed = false;
  /** Block height of the sessions read shown. */
  let sessionsHeight: bigint | undefined;
  let adminsReadAt: number | undefined;
  /** Identities that already caused an admin reload. */
  let adminsAsked = new Set<string>();
  /** Set once the timeline has been opened; it outlives a reload. */
  let historyWanted = false;
  let historyReadAt: number | undefined;
  /** The active sessions shown when the history was last read. */
  let historyActive = '';
  let queue: Promise<unknown> = Promise.resolve();

  function update(patch: Partial<QaState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  const addRuns = (incoming: TestRun[]) => update({ runs: mergeRuns(state.runs, incoming) });

  /** A run with its app named by the published lookups, the ones the shown
   *  catalog was named with, whatever it was named with when it was read. */
  const named = (run: TestRun): TestRun => ({ ...run, app: runApp(run.raw, lookups) ?? run.app });

  /** Run one refresh at a time. */
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  /** Every run and the catalog again. Resolves to whether all of it arrived. */
  async function fullScan(signal: AbortSignal): Promise<boolean> {
    const startedAt = now();
    const fresh = await source.fetchLookups(signal);
    if (signal.aborted) return true;
    const candidate = mergeLookups(lookups, fresh);

    const [scan, cases, supported] = await Promise.allSettled([
      source.fetchAllRuns(candidate, signal),
      source.fetchCases(candidate, signal),
      source.supportsSessions(signal),
    ]);
    // A cancelled scan does not count: it stays due.
    if (signal.aborted) return true;
    lastScanAt = startedAt;

    // New names are published only together with a catalog that uses them.
    if (cases.status === 'fulfilled') lookups = candidate;
    const complete = scan.status === 'fulfilled' && scan.value.complete;
    const scanned = scan.status === 'fulfilled' ? scan.value.runs : [];
    update({
      // Retained runs too: the scan need not have returned every run shown.
      runs: mergeRuns(state.runs, scanned).map(named),
      historyComplete: complete,
      cases: cases.status === 'fulfilled' ? cases.value : state.cases,
      sessionsSupported:
        supported.status === 'fulfilled' ? supported.value : state.sessionsSupported,
    });
    scanFailed = !complete || cases.status === 'rejected' || supported.status === 'rejected';
    return !scanFailed;
  }

  /** A complete sessions read no older than the one shown, not yet published. */
  async function readSessions(signal: AbortSignal): Promise<{ ok: boolean; read?: SessionRead }> {
    try {
      if (state.sessionsSupported === null) {
        const supported = await source.supportsSessions(signal);
        if (signal.aborted) return { ok: true };
        update({ sessionsSupported: supported });
      }
      if (!state.sessionsSupported) return { ok: true };
      const read = await source.fetchSessions(lookups, signal);
      // Nodes answer from different blocks. An older answer would bring back
      // claims that have since expired or finished.
      const older =
        (sessionsHeight !== undefined && read.height < sessionsHeight) ||
        (state.chainNow !== undefined && read.chainNow < state.chainNow);
      return older ? { ok: false } : { ok: true, read };
    } catch {
      return { ok: false };
    }
  }

  /** Every identity seen in the loaded runs and sessions. */
  function seenOwners(): Set<string> {
    const owners = new Set<string>();
    for (const run of state.runs) if (run.ownerId) owners.add(run.ownerId);
    for (const session of state.sessions) if (session.ownerId) owners.add(session.ownerId);
    return owners;
  }

  async function readAdmins(signal: AbortSignal): Promise<boolean> {
    const unknown = [...seenOwners()].filter((id) => !state.admins.has(id) && !adminsAsked.has(id));
    const due = adminsReadAt === undefined || now() - adminsReadAt >= ADMIN_RELOAD_MS;
    if (!due && unknown.length === 0) return true;
    try {
      const admins = await source.fetchAdmins(signal);
      if (signal.aborted) return true;
      adminsReadAt = now();
      for (const id of unknown) adminsAsked.add(id);
      update({ admins });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Past sessions, when the timeline wants them: read again every few minutes,
   * and at once when the set of active sessions changes, since one that left
   * it has just ended.
   */
  async function readHistory(signal: AbortSignal): Promise<boolean> {
    if (!historyWanted || state.sessionsSupported === null) return true;
    if (!state.sessionsSupported) {
      if (state.sessionHistoryStatus !== 'ready') update({ sessionHistoryStatus: 'ready' });
      return true;
    }
    const active = state.sessions
      .map((s) => s.documentId)
      .sort()
      .join();
    const due =
      historyReadAt === undefined ||
      now() - historyReadAt >= HISTORY_RELOAD_MS ||
      active !== historyActive;
    if (!due) return true;
    try {
      const sessions = await source.fetchSessionHistory(now() - LONGEST_RANGE_MS, lookups, signal);
      if (signal.aborted) return true;
      historyReadAt = now();
      historyActive = active;
      update({ sessionHistory: sessions, sessionHistoryStatus: 'ready' });
      return true;
    } catch {
      // What was read before stays shown.
      if (!signal.aborted && state.sessionHistoryStatus !== 'ready') {
        update({ sessionHistoryStatus: 'error' });
      }
      return false;
    }
  }

  /**
   * Read what one writer recorded since its watermark, or since the start of
   * its oldest session when that is not covered yet. The watermark only ever
   * comes from this writer's own proofs.
   */
  async function readWriter(
    signal: AbortSignal,
    owner: string,
    sessions: TestSession[],
  ): Promise<boolean> {
    const known = state.coverage.get(owner) ?? {
      from: firstScanAt,
      watermark: firstScanAt,
      fetched: false,
    };
    const setCoverage = (coverage: Coverage) =>
      update({ coverage: new Map(state.coverage).set(owner, coverage) });
    // Known from here on, even if this read is cancelled.
    if (!state.coverage.has(owner)) setCoverage(known);
    const starts = sessions
      .filter((s) => s.ownerId === owner && s.startedAt !== undefined)
      .map((s) => s.startedAt!);
    const oldest = starts.length > 0 ? Math.min(...starts) : undefined;
    const from =
      oldest !== undefined && oldest < known.from
        ? Math.min(oldest, known.watermark)
        : known.watermark;

    try {
      const read = await source.fetchRunsByOwner(owner, from, lookups, signal);
      if (signal.aborted) return true;
      addRuns(read.runs);
      setCoverage({ from: Math.min(known.from, from), watermark: read.provenAt, fetched: true });
      return true;
    } catch {
      return false;
    }
  }

  async function readWriters(
    signal: AbortSignal,
    owners: Iterable<string>,
    sessions: TestSession[],
  ): Promise<boolean> {
    const results = await Promise.all(
      [...owners].map((owner) => readWriter(signal, owner, sessions)),
    );
    return results.every(Boolean);
  }

  /** Sessions and their writers, then admins, then every other writer. */
  async function sync(signal: AbortSignal): Promise<boolean> {
    const snapshot = await readSessions(signal);
    if (signal.aborted) return true;

    // The sessions' own writers come first, and the new sessions are shown only
    // once those are read: otherwise progress would blink out on every poll.
    const sessions = snapshot.read?.sessions ?? state.sessions;
    const claimants = new Set(sessions.map((s) => s.ownerId).filter(Boolean));
    const claimantsOk = await readWriters(signal, claimants, sessions);
    if (signal.aborted) return true;
    if (snapshot.read) {
      sessionsHeight = snapshot.read.height;
      update({ sessions, chainNow: snapshot.read.chainNow });
    }

    const adminsOk = await readAdmins(signal);
    if (signal.aborted) return true;
    // Writers are never dropped: a removed admin's last runs must still arrive.
    const others = new Set([...state.coverage.keys(), ...state.admins.keys(), ...seenOwners()]);
    for (const owner of claimants) others.delete(owner);
    const othersOk = await readWriters(signal, others, sessions);
    if (signal.aborted) return true;
    const historyOk = await readHistory(signal);
    return snapshot.ok && claimantsOk && adminsOk && othersOk && historyOk;
  }

  function settle(signal: AbortSignal, ok: boolean) {
    if (signal.aborted) return;
    update({ refreshFailed: !ok, updatedAt: ok ? now() : state.updatedAt });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async load() {
      lifetime.abort();
      lifetime = new AbortController();
      const { signal } = lifetime;
      lookups = emptyLookups();
      sessionsHeight = undefined;
      adminsReadAt = undefined;
      adminsAsked = new Set();
      scanFailed = false;
      historyReadAt = undefined;
      queue = Promise.resolve();
      update({
        ...INITIAL,
        status: 'loading',
        sessionHistoryStatus: historyWanted ? 'loading' : 'idle',
      });
      try {
        // Lookups (tier/category/app code→name) first, so documents resolve
        // their integer codes.
        const names = await source.fetchLookups(signal);
        if (signal.aborted) return;
        lookups = names;
        const [cases, scan] = await Promise.all([
          source.fetchCases(names, signal),
          source.fetchAllRuns(names, signal),
        ]);
        if (signal.aborted) return;
        if (scan.provenAt === undefined) {
          throw scan.error ?? new Error('Could not read any test runs');
        }
        firstScanAt = scan.provenAt;
        lastScanAt = now();
        scanFailed = !scan.complete;
        update({
          status: 'ready',
          cases,
          runs: mergeRuns([], scan.runs),
          historyComplete: scan.complete,
        });
        const ok = await exclusive(() => sync(signal));
        settle(signal, ok && scan.complete);
      } catch (err) {
        if (signal.aborted) return;
        update({ status: 'error', error: toError(err) });
      }
    },

    poll(cancel) {
      const generation = lifetime.signal;
      // Ends with the generation, and for an automatic poll also with `cancel`.
      const signal = cancel ? AbortSignal.any([generation, cancel]) : generation;
      const ended = () => (generation.aborted ? undefined : ('skipped' as const));
      return exclusive(async () => {
        if (generation.aborted || state.status !== 'ready') return;
        // It may have been cancelled while waiting behind other work.
        if (signal.aborted) return ended();
        try {
          const due = scanFailed || now() - lastScanAt >= RECONCILE_INTERVAL_MS;
          const scanOk = due ? await fullScan(signal) : true;
          if (signal.aborted) return ended();
          const ok = (await sync(signal)) && scanOk;
          if (signal.aborted) return ended();
          settle(signal, ok);
          if (!ok) throw new Error('Refresh failed');
        } catch (err) {
          if (signal.aborted) return ended();
          throw err;
        }
      });
    },

    adminsChanged() {
      adminsReadAt = undefined;
    },

    reconcile() {
      const { signal } = lifetime;
      return exclusive(async () => {
        if (signal.aborted || state.status !== 'ready') return 0;
        const before = new Set(state.runs.map((r) => r.documentId));
        try {
          const scanOk = await fullScan(signal);
          if (signal.aborted) return 0;
          const ok = (await sync(signal)) && scanOk;
          settle(signal, ok);
        } catch (err) {
          if (signal.aborted) return 0;
          throw err;
        }
        return state.runs.filter((r) => !before.has(r.documentId)).length;
      });
    },

    async refreshTest(testId, app) {
      const { signal } = lifetime;
      if (signal.aborted || state.status !== 'ready') return;
      try {
        const incoming = await source.fetchRunsForTest(testId, lookups, app, signal);
        // A full scan may have published newer names while this was in flight.
        // The rows still count: it need not have read the same runs.
        if (!signal.aborted) addRuns(incoming.map(named));
      } catch (err) {
        if (!signal.aborted) throw err;
      }
    },

    loadSessionHistory() {
      if (historyWanted) return Promise.resolve();
      historyWanted = true;
      update({ sessionHistoryStatus: 'loading' });
      // A load still under way reads them itself, at the end.
      if (state.status !== 'ready') return Promise.resolve();
      const { signal } = lifetime;
      return exclusive(async () => {
        if (!signal.aborted) await readHistory(signal);
      });
    },

    dispose() {
      lifetime.abort();
      listeners.clear();
    },
  };
}
