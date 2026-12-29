// `qa-summary.json`: the dashboard's headline counts as a static file, for
// readers that do not run the Evo SDK. "Latest result" and "release family"
// are the dashboard's own rules. Apart from the configured contract and
// network, the file holds only integers, app codes, a release number and a
// prerelease tag of fixed shape: no text read from the chain.

import type { AppConfig } from '../config';
import { emptyLookups, type TestCase, type TestRun } from '../sdk/types';
import { buildViews, type TestCaseView } from './compute';
import type { QaSource } from './qaStore';
import {
  commitOf,
  commitsToRead,
  createRelease,
  fetchFamily,
  NO_RELEASE,
  type Release,
} from './release';
import { sameBuild } from './sessions';

export interface Counts {
  cases: number;
  recorded: number;
  pass: number;
  fail: number;
  blocked: number;
  skipped: number;
}

export interface ScopeCounts {
  totals: Counts;
  by_app: Record<string, Counts>;
}

export interface QaSummary {
  schema_version: 1;
  generated_at: string;
  network: string;
  contract_id: string;
  release: string;
  newest_prerelease: { tag: string; commit: string | null } | null;
  family_latest: ScopeCounts;
  newest_prerelease_only: ScopeCounts;
}

export interface Prerelease {
  tag: string;
  /** Full commit hash the tag points at. */
  commit: string;
}

export interface SummaryInput {
  generatedAt: number;
  network: string;
  contractId: string;
  appCodes: string[];
  cases: TestCase[];
  runs: TestRun[];
  release: Release;
  prerelease: Prerelease | null;
}

export interface SummaryDeps {
  source: Pick<QaSource, 'fetchLookups' | 'fetchCases' | 'fetchAllRuns'>;
  fetch: typeof fetch;
  /** Output of `git ls-remote --tags` for the platform repository. */
  listTags: () => Promise<string>;
  now: () => number;
}

const PRERELEASE_CHANNELS = ['dev', 'alpha', 'beta', 'rc'];
const PRERELEASE_TAG = /^v(\d{1,4}\.\d{1,4})\.(\d{1,4})-(dev|alpha|beta|rc)\.(\d{1,4})$/;
const TAG_LINE = /^([0-9a-f]{40})\trefs\/tags\/(.+?)(\^\{\})?$/;

/** The newest prerelease tag of a release family, such as "5.2". */
export function newestPrerelease(lsRemote: string, family: string): Prerelease | null {
  const commits = new Map<string, string>();
  for (const line of lsRemote.split('\n')) {
    const match = TAG_LINE.exec(line.trim());
    if (!match) continue;
    const [, sha, tag, peeled] = match;
    // An annotated tag is listed twice; the peeled line names its commit.
    if (peeled || !commits.has(tag)) commits.set(tag, sha);
  }
  let newest: (Prerelease & { order: number[] }) | null = null;
  for (const [tag, commit] of commits) {
    const match = PRERELEASE_TAG.exec(tag);
    if (match?.[1] !== family) continue;
    const order = [Number(match[2]), PRERELEASE_CHANNELS.indexOf(match[3]), Number(match[4])];
    const differs = order.findIndex((n, i) => n !== newest?.order[i]);
    if (!newest || (differs >= 0 && order[differs] > newest.order[differs])) {
      newest = { tag, commit, order };
    }
  }
  return newest && { tag: newest.tag, commit: newest.commit };
}

/** The dashboard's release rules over these builds. The page shows a build it
 *  cannot read as unknown; here a failed read would silently lower the counts,
 *  so only a commit GitHub does not have is unknown. */
async function readRelease(buildRefs: string[], get: typeof fetch): Promise<Release> {
  const family = async (ref: string) => {
    try {
      return await fetchFamily(ref, get);
    } catch (err) {
      if (ref !== 'HEAD' && err instanceof Error && err.message.endsWith('HTTP 404')) return null;
      throw err;
    }
  };
  const head = await family('HEAD');
  const read = new Map<string, string>();
  for (const commit of commitsToRead(buildRefs, read)) {
    const found = await family(commit);
    if (found) read.set(commit, found);
  }
  return createRelease(buildRefs, read, head);
}

const COUNT_KEYS = ['cases', 'recorded', 'pass', 'fail', 'blocked', 'skipped'] as const;

function noCounts(): Counts {
  return { cases: 0, recorded: 0, pass: 0, fail: 0, blocked: 0, skipped: 0 };
}

/** Counts the results on the current release; `recorded` is their sum. */
function countViews(views: TestCaseView[]): Counts {
  const counts = noCounts();
  counts.cases = views.length;
  for (const { latestRun, latestOtherRelease } of views) {
    const result = latestRun?.result;
    if (!result || result === 'unknown' || latestOtherRelease !== undefined) continue;
    counts.recorded += 1;
    counts[result] += 1;
  }
  return counts;
}

function sumCounts(all: Counts[]): Counts {
  const sum = noCounts();
  for (const counts of all) for (const key of COUNT_KEYS) sum[key] += counts[key];
  return sum;
}

const APP_CODE = /^(0|[1-9]\d{0,8})$/;

export function buildQaSummary(input: SummaryInput): QaSummary {
  const { cases, runs, release, prerelease } = input;
  if (!release.current) throw new Error('Could not tell the current release family');

  const codes = [...new Set([...input.appCodes, ...cases.map((c) => c.app ?? '')])];
  if (!codes.every((code) => APP_CODE.test(code))) {
    throw new Error('A test case or app lookup has no integer app code');
  }

  const scope = (scopedRuns: TestRun[], scopedRelease: Release): ScopeCounts => {
    const byApp = codes.map((app) => {
      const filters = { app, network: null, buildRef: null };
      return [app, countViews(buildViews(cases, scopedRuns, filters, scopedRelease))] as const;
    });
    return {
      totals: sumCounts(byApp.map(([, counts]) => counts)),
      by_app: Object.fromEntries(byApp),
    };
  };

  // A build reference names the prerelease by its commit or by its tag.
  const onPrerelease = ({ buildRef }: TestRun) =>
    !!prerelease &&
    buildRef !== null &&
    (buildRef === prerelease.tag || sameBuild(commitOf(buildRef) ?? '', prerelease.commit));

  return {
    schema_version: 1,
    generated_at: new Date(input.generatedAt).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    network: input.network,
    contract_id: input.contractId,
    release: release.current,
    newest_prerelease: prerelease && {
      tag: prerelease.tag,
      commit: prerelease.commit.slice(0, 10),
    },
    family_latest: scope(runs, release),
    newest_prerelease_only: scope(runs.filter(onPrerelease), NO_RELEASE),
  };
}

function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`Invalid QA summary: ${what}`);
}

/** An object with exactly these keys. */
function record(value: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  check(typeof value === 'object' && value !== null && !Array.isArray(value), what);
  check(Object.keys(value).sort().join() === [...keys].sort().join(), `keys of ${what}`);
  return value as Record<string, unknown>;
}

function text(value: unknown, pattern: RegExp, what: string): string {
  check(typeof value === 'string' && pattern.test(value), what);
  return value;
}

function checkCounts(value: unknown, what: string): Counts {
  const counts = record(value, COUNT_KEYS, what) as unknown as Counts;
  check(
    COUNT_KEYS.every((key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0),
    `${what} is not all counts`,
  );
  const { cases, recorded, pass, fail, blocked, skipped } = counts;
  check(recorded === pass + fail + blocked + skipped && recorded <= cases, `sums of ${what}`);
  return counts;
}

function checkScope(value: unknown, what: string): void {
  const scope = record(value, ['totals', 'by_app'], what);
  const { by_app } = scope;
  check(typeof by_app === 'object' && by_app !== null && !Array.isArray(by_app), what);
  const codes = Object.keys(by_app);
  check(codes.every((code) => APP_CODE.test(code)), `app codes of ${what}`);
  const byApp = Object.values(by_app).map((c) => checkCounts(c, `an app of ${what}`));
  const totals = checkCounts(scope.totals, `totals of ${what}`);
  const sum = sumCounts(byApp);
  check(COUNT_KEYS.every((key) => totals[key] === sum[key]), `totals of ${what}`);
}

/** Throws unless the value is a well-formed summary with nothing added. */
export function assertQaSummary(value: unknown): asserts value is QaSummary {
  const summary = record(
    value,
    [
      'schema_version',
      'generated_at',
      'network',
      'contract_id',
      'release',
      'newest_prerelease',
      'family_latest',
      'newest_prerelease_only',
    ],
    'the file',
  );
  check(summary.schema_version === 1, 'schema_version');
  text(summary.generated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, 'generated_at');
  text(summary.network, /^(mainnet|testnet|devnet|local)$/, 'network');
  text(summary.contract_id, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'contract_id');
  const release = text(summary.release, /^\d{1,4}\.\d{1,4}$/, 'release');
  if (summary.newest_prerelease !== null) {
    const newest = record(summary.newest_prerelease, ['tag', 'commit'], 'newest_prerelease');
    const tag = text(newest.tag, PRERELEASE_TAG, 'tag');
    check(tag.startsWith(`v${release}.`), 'tag of another release');
    if (newest.commit !== null) text(newest.commit, /^[0-9a-f]{7,40}$/, 'commit');
  }
  checkScope(summary.family_latest, 'family_latest');
  checkScope(summary.newest_prerelease_only, 'newest_prerelease_only');
}

/** Read the contract and GitHub, and summarise. Fails rather than publish
 *  counts from a partial read. */
export async function generateQaSummary(
  config: AppConfig,
  deps: SummaryDeps,
): Promise<QaSummary> {
  const { signal } = new AbortController();
  const generatedAt = deps.now();
  const lookups = await deps.source.fetchLookups(signal);
  // A failed lookup read comes back empty; apps without tests would be lost.
  if (lookups.app.size === 0) throw new Error('Could not read the app lookup');

  // Read without the lookup names, so cases and runs keep their integer app
  // codes and no name from the chain comes along.
  const [cases, scan] = await Promise.all([
    deps.source.fetchCases(emptyLookups(), signal),
    deps.source.fetchAllRuns(emptyLookups(), signal),
  ]);
  if (!scan.complete) throw scan.error ?? new Error('Could not read all test runs');
  if (cases.length === 0) throw new Error('No test cases');

  const builds = [...new Set(scan.runs.flatMap((r) => r.buildRef ?? []))];
  const release = await readRelease(builds, deps.fetch);
  const summary = buildQaSummary({
    generatedAt,
    network: config.network,
    contractId: config.contractId,
    appCodes: [...lookups.app.keys()],
    cases,
    runs: scan.runs,
    release,
    prerelease: release.current
      ? newestPrerelease(await deps.listTags(), release.current)
      : null,
  });
  assertQaSummary(summary);
  return summary;
}
