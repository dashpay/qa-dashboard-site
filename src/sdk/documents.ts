// Fetch + normalise dash-qa documents from Dash Platform.

import type { AppConfig } from '../config';
import {
  DEMO_ADMINS,
  DEMO_CASES,
  demoPastSessions,
  demoRuns,
  demoSessions,
  isDemoContract,
} from '../data/demo';
import { getConnectedSdk } from './client';
import { withDeadline, type ReadOptions } from './deadline';
import {
  normalizeTestCase,
  normalizeTestRun,
  normalizeTestSession,
  SESSION_STATUSES,
  type RawDocument,
} from './normalize';
import { PAGE_LIMIT, scanAll, scanAtOneHeight, scanPages, type PageFetcher } from './scan';
import { emptyLookups, type Lookups, type TestCase, type TestRun, type TestSession } from './types';

// Demo sessions and their runs are placed relative to the first demo read, so
// elapsed times keep counting across refreshes.
let demoStart: number | undefined;
const demoTime = () => (demoStart ??= Date.now());

/** Sessions last renewed longer ago than this are not read. */
const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;

type WhereClause = [string, string, unknown];
type OrderClause = [string, 'asc' | 'desc'];

interface DocumentsQuery {
  dataContractId: string;
  documentTypeName: string;
  where?: WhereClause[];
  orderBy?: OrderClause[];
  limit?: number;
  startAfter?: string;
}

/** Page fetcher for a document query, with each page's proof metadata. */
async function pagesOf(
  config: AppConfig,
  base: Omit<DocumentsQuery, 'limit' | 'startAfter'>,
  read: ReadOptions,
): Promise<PageFetcher> {
  read.signal?.throwIfAborted();
  const sdk = await getConnectedSdk(config);
  return async (startAfter) => {
    const query: DocumentsQuery = { ...base, limit: PAGE_LIMIT };
    if (startAfter) query.startAfter = startAfter;
    // The facade types the query loosely; cast at this single boundary.
    const result = (await withDeadline(
      () => sdk.documents.queryWithProof(query as never),
      read,
    )) as unknown as {
      data: Map<string, RawDocument | undefined>;
      metadata: { height?: bigint; timeMs?: bigint };
    };
    const { height, timeMs } = result.metadata;
    return {
      entries: [...result.data.entries()].map(([id, doc]) => [String(id), doc]),
      height: height ?? undefined,
      // `Number(undefined)` would be a time too; an absent one must fail the page.
      timeMs: timeMs == null ? Number.NaN : Number(timeMs),
    };
  };
}

/** Every document a query matches. Fails rather than return part of them. */
async function queryAll(
  config: AppConfig,
  base: Omit<DocumentsQuery, 'limit' | 'startAfter'>,
  read: ReadOptions,
): Promise<Array<[string, RawDocument]>> {
  return (await scanAll(await pagesOf(config, base, read), read)).documents;
}

/**
 * Fetch the lookup document types (tier / category / app) and build code→name
 * maps. Normalized (v3+) contracts split these out and reference them by
 * integer FK. Tolerant: a contract without a given lookup type yields an empty
 * map and values pass through unresolved.
 */
async function fetchLookupMap(
  config: AppConfig,
  documentTypeName: string,
  read: ReadOptions,
): Promise<Map<string, string>> {
  try {
    const raw = await queryAll(config, { dataContractId: config.contractId, documentTypeName }, read);
    const map = new Map<string, string>();
    for (const [, doc] of raw) {
      const props = doc.properties ?? {};
      const code = props.code;
      const name = props.name;
      if (code != null && name != null) map.set(String(code), String(name));
    }
    return map;
  } catch {
    read.signal?.throwIfAborted();
    return new Map();
  }
}

/**
 * Reverse-resolve identity ids to DPNS usernames (for showing who submitted a
 * run). Returns a map only for ids that have a name; callers fall back to a
 * short id prefix for the rest. Resolves each id independently and tolerantly.
 */
export async function resolveOwnerNames(
  config: AppConfig,
  ownerIds: string[],
  read: ReadOptions = {},
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (isDemoContract(config.contractId) || ownerIds.length === 0) return out;
  const sdk = await getConnectedSdk(config);
  await Promise.all(
    ownerIds.map(async (id) => {
      try {
        const name = await withDeadline(() => sdk.dpns.username(id), read);
        if (name) out.set(id, name);
      } catch {
        read.signal?.throwIfAborted();
        // no name / lookup failed — caller falls back to an id prefix
      }
    }),
  );
  return out;
}

export async function fetchLookups(config: AppConfig, read: ReadOptions = {}): Promise<Lookups> {
  if (isDemoContract(config.contractId)) return emptyLookups();
  const [tier, category, app] = await Promise.all([
    fetchLookupMap(config, 'tier', read),
    fetchLookupMap(config, 'category', read),
    fetchLookupMap(config, 'app', read),
  ]);
  return { tier, category, app };
}

/** Fetch all `testCase` documents (resolving lookup FKs when provided). */
export async function fetchTestCases(
  config: AppConfig,
  lookups?: Lookups,
  read: ReadOptions = {},
): Promise<TestCase[]> {
  if (isDemoContract(config.contractId)) return DEMO_CASES;
  const raw = await queryAll(
    config,
    { dataContractId: config.contractId, documentTypeName: config.testCaseDocumentType },
    read,
  );
  return raw
    .map(([id, doc]) => normalizeTestCase(id, doc, lookups))
    .filter((c): c is TestCase => c !== null);
}

export interface RunScan {
  runs: TestRun[];
  /** Earliest block time among the pages read; undefined when none was. */
  provenAt: number | undefined;
  /** True only when every page succeeded. */
  complete: boolean;
  error?: Error;
}

export interface OwnerRuns {
  runs: TestRun[];
  provenAt: number;
}

export interface SessionRead {
  sessions: TestSession[];
  /** Block time of the read: the "now" leases are judged by. */
  chainNow: number;
  /** Block height every page of the read was made at. */
  height: bigint;
}

function toRuns(raw: Array<[string, RawDocument]>, lookups?: Lookups): TestRun[] {
  return raw
    .map(([id, doc]) => normalizeTestRun(id, doc, lookups))
    .filter((r): r is TestRun => r !== null);
}

/**
 * Read every `testRun`, newest first, whoever recorded them.
 *
 * The dash-qa contract indexes `$createdAt` only as the last property of
 * composite indices, so Platform can't order *all* runs by time in one query.
 * We page through every run (primary-key order) and sort client-side. The scan
 * has no cap: any limit would drop arbitrary runs, not the oldest ones.
 */
export async function scanTestRuns(
  config: AppConfig,
  lookups?: Lookups,
  read: ReadOptions = {},
): Promise<RunScan> {
  if (isDemoContract(config.contractId)) {
    return { runs: newestFirst(demoRuns(demoTime())), provenAt: Date.now(), complete: true };
  }
  const scan = await scanPages(
    await pagesOf(
      config,
      { dataContractId: config.contractId, documentTypeName: config.testRunDocumentType },
      read,
    ),
    read,
  );
  return {
    runs: newestFirst(toRuns(scan.documents, lookups)),
    provenAt: scan.provenAt,
    complete: scan.complete,
    error: scan.error,
  };
}

/** Everything one identity recorded from `from` on (inclusive). */
export async function fetchRunsByOwner(
  config: AppConfig,
  owner: string,
  from: number,
  lookups?: Lookups,
  read: ReadOptions = {},
): Promise<OwnerRuns> {
  if (isDemoContract(config.contractId)) {
    return {
      runs: demoRuns(demoTime()).filter((r) => r.ownerId === owner && r.executedAt >= from),
      provenAt: Date.now(),
    };
  }
  const scan = await scanAll(
    await pagesOf(
      config,
      {
        dataContractId: config.contractId,
        documentTypeName: config.testRunDocumentType,
        where: [
          ['$ownerId', '==', owner],
          ['$createdAt', '>=', from],
        ],
        orderBy: [['$createdAt', 'asc']],
      },
      read,
    ),
    read,
  );
  // A successful scan has read at least one page, so it has a block time.
  return { runs: toRuns(scan.documents, lookups), provenAt: scan.provenAt! };
}

/** Whether the contract has the `testSession` type, from a fresh fetch. */
export async function supportsSessions(
  config: AppConfig,
  read: ReadOptions = {},
): Promise<boolean> {
  if (isDemoContract(config.contractId)) return true;
  read.signal?.throwIfAborted();
  const sdk = await getConnectedSdk(config);
  const contract = await withDeadline(() => sdk.contracts.fetch(config.contractId), read);
  if (!contract) throw new Error('Contract not found');
  return 'testSession' in contract.schemas;
}

/**
 * Sessions still marked active and renewed within the last day, live or
 * expired, read at one block height.
 */
export async function fetchSessions(
  config: AppConfig,
  lookups?: Lookups,
  read: ReadOptions = {},
): Promise<SessionRead> {
  if (isDemoContract(config.contractId)) {
    return { sessions: demoSessions(demoTime()), chainNow: Date.now(), height: 0n };
  }
  const scan = await scanAtOneHeight(
    await pagesOf(
      config,
      {
        dataContractId: config.contractId,
        documentTypeName: 'testSession',
        where: [
          ['status', '==', 'active'],
          ['$updatedAt', '>', Date.now() - SESSION_WINDOW_MS],
        ],
        orderBy: [['$updatedAt', 'asc']],
      },
      read,
    ),
    read,
  );
  return {
    sessions: scan.documents
      .map(([id, doc]) => normalizeTestSession(id, doc, lookups))
      .filter((s): s is TestSession => s !== null),
    // A complete read has checked both on every page.
    chainNow: scan.provenAt!,
    height: scan.height!,
  };
}

/**
 * Sessions of every status last written after `since`, for looking back: the
 * finished ones, and the ones that ran out without being closed. Each status
 * is read at one block height.
 */
export async function fetchSessionHistory(
  config: AppConfig,
  since: number,
  lookups?: Lookups,
  read: ReadOptions = {},
): Promise<TestSession[]> {
  if (isDemoContract(config.contractId)) {
    const time = demoTime();
    return [...demoSessions(time), ...demoPastSessions(time)].filter(
      (s) => (s.heartbeatAt ?? 0) > since,
    );
  }
  const scans = await Promise.all(
    SESSION_STATUSES.map(async (status) =>
      scanAtOneHeight(
        await pagesOf(
          config,
          {
            dataContractId: config.contractId,
            documentTypeName: 'testSession',
            where: [
              ['status', '==', status],
              ['$updatedAt', '>', since],
            ],
            orderBy: [['$updatedAt', 'asc']],
          },
          read,
        ),
        read,
      ),
    ),
  );
  return scans
    .flatMap((scan) => scan.documents)
    .map(([id, doc]) => normalizeTestSession(id, doc, lookups))
    .filter((s): s is TestSession => s !== null);
}

/** Labels of the identities allowed to record runs, keyed by identity id. */
export async function fetchAdmins(
  config: AppConfig,
  read: ReadOptions = {},
): Promise<Map<string, string>> {
  if (isDemoContract(config.contractId)) return DEMO_ADMINS;
  const raw = await queryAll(
    config,
    { dataContractId: config.contractId, documentTypeName: 'admin' },
    read,
  );
  const admins = new Map<string, string>();
  for (const [, doc] of raw) {
    const { identity, label } = doc.properties ?? {};
    if (identity != null) admins.set(String(identity), label != null ? String(label) : '');
  }
  return admins;
}

function newestFirst(runs: TestRun[]): TestRun[] {
  return [...runs].sort((a, b) => b.executedAt - a.executedAt);
}

/** The integer code of an app name, from the `app` lookup (code → name). */
function appCodeOf(app: string | undefined, lookups?: Lookups): number | undefined {
  if (!app || !lookups) return undefined;
  for (const [code, name] of lookups.app) {
    if (name === app && /^\d+$/.test(code)) return Number(code);
  }
  return undefined;
}

/**
 * Fetch one test's runs in one app (for per-row refresh). Test ids repeat
 * across apps, so a test is the pair (app, testId).
 *
 * Runs are recorded by any identity the contract owner listed as an admin, so
 * the query does not name a recorder: it uses the contract's
 * `[app,testId,$createdAt]` index. When the app's code is not known (a contract
 * without the `app` lookup), or that query is refused, it falls back to
 * fetching all runs and filtering client-side.
 */
export async function fetchRunsForTest(
  config: AppConfig,
  testId: string,
  lookups?: Lookups,
  app?: string,
  read: ReadOptions = {},
): Promise<TestRun[]> {
  const matches = (r: TestRun) => r.testId === testId && (!app || r.app === app);

  if (isDemoContract(config.contractId)) {
    return newestFirst(demoRuns(demoTime()).filter(matches));
  }

  const appCode = appCodeOf(app, lookups);
  if (appCode !== undefined) {
    try {
      const raw = await queryAll(
        config,
        {
          dataContractId: config.contractId,
          documentTypeName: config.testRunDocumentType,
          where: [
            ['app', '==', appCode],
            ['testId', '==', testId],
          ],
        },
        read,
      );
      return newestFirst(toRuns(raw, lookups));
    } catch {
      read.signal?.throwIfAborted();
      // index/where unsupported — fall back to the full scan below
    }
  }

  const scan = await scanTestRuns(config, lookups, read);
  if (scan.error) throw scan.error;
  return scan.runs.filter(matches);
}
