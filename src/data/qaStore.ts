// The dashboard's loaded data and the rules for keeping it current. Framework
// free; useQaData binds it to React.

import type { RunScan, SessionRead, OwnerRuns } from '../sdk/documents';
import type { Lookups, TestCase, TestRun, TestSession } from '../sdk/types';
import { emptyLookups } from '../sdk/types';
import { mergeRuns } from './compute';

export const RECONCILE_INTERVAL_MS = 60 * 60_000;
export const ADMIN_RELOAD_MS = 5 * 60_000;

export interface QaSource {
  fetchLookups: () => Promise<Lookups>;
  fetchCases: (lookups: Lookups) => Promise<TestCase[]>;
  fetchAllRuns: (lookups: Lookups) => Promise<RunScan>;
  fetchRunsByOwner: (owner: string, from: number, lookups: Lookups) => Promise<OwnerRuns>;
  fetchRunsForTest: (testId: string, lookups: Lookups, app?: string) => Promise<TestRun[]>;
  supportsSessions: () => Promise<boolean>;
  fetchSessions: (lookups: Lookups) => Promise<SessionRead>;
  fetchAdmins: () => Promise<Map<string, string>>;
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
  chainNow: number | undefined;
  /** Device time of the last successful sessions read. */
  sessionsFetchedAt: number | undefined;
  admins: Map<string, string>;
  coverage: Map<string, Coverage>;
  /** Device time of the last fully successful load or poll. */
  updatedAt: number | undefined;
  refreshFailed: boolean;
}

export interface QaStore {
  getState: () => QaState;
  subscribe: (listener: () => void) => () => void;
  load: () => Promise<void>;
  poll: () => Promise<void>;
  /** Full scan of all runs and the catalog; resolves to the number of new runs. */
  reconcile: () => Promise<number>;
  refreshTest: (testId: string, app?: string) => Promise<void>;
  dispose: () => void;
}

/** True when every run of a session has been read. */
export function runsLoaded(coverage: Map<string, Coverage>, session: TestSession): boolean {
  const writer = coverage.get(session.ownerId);
  return !!writer?.fetched && session.startedAt !== undefined && writer.from <= session.startedAt;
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
  sessionsFetchedAt: undefined,
  admins: new Map(),
  coverage: new Map(),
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

  // Every load starts a new generation; responses of older ones are dropped.
  let generation = 0;
  let lookups = emptyLookups();
  /** Block time the first full run scan is complete up to. */
  let firstScanAt = 0;
  let lastScanAt = 0;
  let scanFailed = false;
  let adminsReadAt: number | undefined;
  /** Identities that already caused an admin reload. */
  let adminsAsked = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  function update(patch: Partial<QaState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  const addRuns = (incoming: TestRun[]) => update({ runs: mergeRuns(state.runs, incoming) });

  /** Run one refresh at a time. */
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  /** Every run and the catalog again. Resolves to whether all of it arrived. */
  async function fullScan(gen: number): Promise<boolean> {
    lastScanAt = now();
    const fresh = await source.fetchLookups();
    if (gen !== generation) return true;
    lookups = mergeLookups(lookups, fresh);

    const [scan, cases, supported] = await Promise.allSettled([
      source.fetchAllRuns(lookups),
      source.fetchCases(lookups),
      source.supportsSessions(),
    ]);
    if (gen !== generation) return true;

    const complete = scan.status === 'fulfilled' && scan.value.complete;
    update({
      runs: scan.status === 'fulfilled' ? mergeRuns(state.runs, scan.value.runs) : state.runs,
      historyComplete: complete,
      cases: cases.status === 'fulfilled' ? cases.value : state.cases,
      sessionsSupported:
        supported.status === 'fulfilled' ? supported.value : state.sessionsSupported,
    });
    scanFailed = !complete || cases.status === 'rejected' || supported.status === 'rejected';
    return !scanFailed;
  }

  async function readSessions(gen: number): Promise<boolean> {
    try {
      if (state.sessionsSupported === null) {
        const supported = await source.supportsSessions();
        if (gen !== generation) return true;
        update({ sessionsSupported: supported });
      }
      if (!state.sessionsSupported) return true;
      const read = await source.fetchSessions(lookups);
      if (gen !== generation) return true;
      update({ sessions: read.sessions, chainNow: read.chainNow, sessionsFetchedAt: now() });
      return true;
    } catch {
      return false;
    }
  }

  /** Every identity seen in the loaded runs and sessions. */
  function seenOwners(): Set<string> {
    const owners = new Set<string>();
    for (const run of state.runs) if (run.ownerId) owners.add(run.ownerId);
    for (const session of state.sessions) if (session.ownerId) owners.add(session.ownerId);
    return owners;
  }

  async function readAdmins(gen: number): Promise<boolean> {
    const unknown = [...seenOwners()].filter((id) => !state.admins.has(id) && !adminsAsked.has(id));
    const due = adminsReadAt === undefined || now() - adminsReadAt >= ADMIN_RELOAD_MS;
    if (!due && unknown.length === 0) return true;
    try {
      const admins = await source.fetchAdmins();
      if (gen !== generation) return true;
      adminsReadAt = now();
      for (const id of unknown) adminsAsked.add(id);
      update({ admins });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Read what one writer recorded since its watermark, or since the start of
   * its oldest loaded session when that is not covered yet. The watermark only
   * ever comes from this writer's own proofs.
   */
  async function readWriter(gen: number, owner: string): Promise<boolean> {
    const known = state.coverage.get(owner) ?? {
      from: firstScanAt,
      watermark: firstScanAt,
      fetched: false,
    };
    const starts = state.sessions
      .filter((s) => s.ownerId === owner && s.startedAt !== undefined)
      .map((s) => s.startedAt!);
    const oldest = starts.length > 0 ? Math.min(...starts) : undefined;
    const from =
      oldest !== undefined && oldest < known.from
        ? Math.min(oldest, known.watermark)
        : known.watermark;

    const setCoverage = (coverage: Coverage) =>
      update({ coverage: new Map(state.coverage).set(owner, coverage) });
    try {
      const read = await source.fetchRunsByOwner(owner, from, lookups);
      if (gen !== generation) return true;
      addRuns(read.runs);
      setCoverage({ from: Math.min(known.from, from), watermark: read.provenAt, fetched: true });
      return true;
    } catch {
      if (gen === generation) setCoverage(known);
      return false;
    }
  }

  /** Sessions, then admins, then each known writer's new runs. */
  async function sync(gen: number): Promise<boolean> {
    const sessionsOk = await readSessions(gen);
    if (gen !== generation) return true;
    const adminsOk = await readAdmins(gen);
    if (gen !== generation) return true;
    // Writers are never dropped: a removed admin's last runs must still arrive.
    const writers = new Set([...state.coverage.keys(), ...state.admins.keys(), ...seenOwners()]);
    const results = await Promise.all([...writers].map((owner) => readWriter(gen, owner)));
    return sessionsOk && adminsOk && results.every(Boolean);
  }

  function settle(gen: number, ok: boolean) {
    if (gen !== generation) return;
    update({ refreshFailed: !ok, updatedAt: ok ? now() : state.updatedAt });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async load() {
      const gen = ++generation;
      lookups = emptyLookups();
      adminsReadAt = undefined;
      adminsAsked = new Set();
      scanFailed = false;
      queue = Promise.resolve();
      update({ ...INITIAL, status: 'loading' });
      try {
        // Lookups (tier/category/app code→name) first, so documents resolve
        // their integer codes.
        const names = await source.fetchLookups();
        if (gen !== generation) return;
        lookups = names;
        const [cases, scan] = await Promise.all([
          source.fetchCases(names),
          source.fetchAllRuns(names),
        ]);
        if (gen !== generation) return;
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
        const ok = await exclusive(() => sync(gen));
        settle(gen, ok && scan.complete);
      } catch (err) {
        if (gen !== generation) return;
        update({ status: 'error', error: err instanceof Error ? err : new Error(String(err)) });
      }
    },

    poll() {
      const gen = generation;
      return exclusive(async () => {
        if (gen !== generation || state.status !== 'ready') return;
        const due = scanFailed || now() - lastScanAt >= RECONCILE_INTERVAL_MS;
        const scanOk = due ? await fullScan(gen) : true;
        if (gen !== generation) return;
        const ok = (await sync(gen)) && scanOk;
        settle(gen, ok);
        if (!ok && gen === generation) throw new Error('Refresh failed');
      });
    },

    reconcile() {
      const gen = generation;
      return exclusive(async () => {
        if (gen !== generation || state.status !== 'ready') return 0;
        const before = new Set(state.runs.map((r) => r.documentId));
        const scanOk = await fullScan(gen);
        if (gen !== generation) return 0;
        const ok = (await sync(gen)) && scanOk;
        settle(gen, ok);
        return state.runs.filter((r) => !before.has(r.documentId)).length;
      });
    },

    async refreshTest(testId, app) {
      const gen = generation;
      if (state.status !== 'ready') return;
      const incoming = await source.fetchRunsForTest(testId, lookups, app);
      if (gen === generation) addRuns(incoming);
    },

    dispose() {
      generation += 1;
      listeners.clear();
    },
  };
}
