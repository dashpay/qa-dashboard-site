// Pure client-side aggregation. Dash Platform has no GROUP BY, so the
// "latest run per test" reduction and the tier × category matrix are all
// computed here from the fetched document sets.

import type {
  Category,
  DisplayResult,
  ImplStatus,
  TestCase,
  TestRun,
  Tier,
} from '../sdk/types';
import { byKnownOrder, CATEGORY_ORDER, TIER_ORDER } from '../sdk/types';
import { displayResult, NO_RELEASE, otherRelease, type Release } from './release';
import { compareLatest, testKey } from './sessions';

export interface TestCaseView {
  testCase: TestCase;
  /** Newest run on the current release family, else the newest of all. */
  latestRun: TestRun | null;
  latestResult: DisplayResult; // 'unknown' when there are no (matching) runs
  /** Release of `latestRun`, when it is not the current family. */
  latestOtherRelease?: string;
  runCount: number;
  history: TestRun[]; // newest first
}

export interface Filters {
  app: string | null;
  network: string | null;
  buildRef: string | null;
  tier: Tier | null;
  category: Category | null;
  tag: string | null;
  result: DisplayResult | 'any';
  implStatus: ImplStatus | 'any';
  search: string;
}

export const EMPTY_FILTERS: Filters = {
  app: null,
  network: null,
  buildRef: null,
  tier: null,
  category: null,
  tag: null,
  result: 'any',
  implStatus: 'any',
  search: '',
};

export interface FilterOptions {
  apps: string[];
  networks: string[];
  buildRefs: string[];
  tiers: Tier[];
  categories: Category[];
  tags: string[];
}

export interface MatrixCell {
  tier: Tier;
  category: Category;
  total: number;
  counts: Record<DisplayResult, number>;
}

export interface Summary {
  totalCases: number;
  totalRuns: number;
  resultCounts: Record<DisplayResult, number>;
  implCounts: Record<ImplStatus, number>;
  lastRunAt: number | null;
  distinctBuilds: number;
  distinctNetworks: number;
}

function emptyResultCounts(): Record<DisplayResult, number> {
  return { pass: 0, 'pass-other': 0, fail: 0, blocked: 0, skipped: 0, unknown: 0 };
}

/** Group runs by test, (app, testId), newest first. */
export function groupRunsByTest(runs: TestRun[]): Map<string, TestRun[]> {
  const byTest = new Map<string, TestRun[]>();
  for (const run of runs) {
    const key = testKey(run.app, run.testId);
    const list = byTest.get(key);
    if (list) list.push(run);
    else byTest.set(key, [run]);
  }
  for (const list of byTest.values()) list.sort((a, b) => compareLatest(b, a));
  return byTest;
}

/** Derive the available filter option lists from the full (unfiltered) data. */
export function deriveFilterOptions(cases: TestCase[], runs: TestRun[]): FilterOptions {
  const apps = new Set<string>();
  const networks = new Set<string>();
  const buildRefs = new Set<string>();
  for (const run of runs) {
    if (run.network) networks.add(run.network);
    if (run.buildRef) buildRefs.add(run.buildRef);
    if (run.app) apps.add(run.app);
  }
  const tiers = new Set<Tier>();
  const categories = new Set<Category>();
  const tags = new Set<string>();
  for (const c of cases) {
    if (c.tier) tiers.add(c.tier);
    if (c.category) categories.add(c.category);
    if (c.app) apps.add(c.app);
    for (const t of c.tags) tags.add(t);
  }
  return {
    apps: [...apps].sort(),
    networks: [...networks].sort(),
    buildRefs: [...buildRefs].sort(),
    tiers: [...tiers].sort(byKnownOrder(TIER_ORDER)),
    categories: [...categories].sort(byKnownOrder(CATEGORY_ORDER)),
    tags: [...tags].sort(),
  };
}

/**
 * Build the per-test views. `app` is a top-level scope: it filters BOTH the
 * test cases and the runs, so the matrix, summary and list all reflect the
 * selected app. `network`/`buildRef` further scope the runs. Results are then
 * reduced to latest-per-test and merged with the cases. Runs whose testId has
 * no matching testCase are dropped — the table is the test-case catalog, not a
 * raw run log.
 */
export function buildViews(
  cases: TestCase[],
  runs: TestRun[],
  filters: Pick<Filters, 'network' | 'buildRef' | 'app'>,
  release: Release = NO_RELEASE,
): TestCaseView[] {
  const scopedCases = filters.app ? cases.filter((c) => c.app === filters.app) : cases;
  const scopedRuns = runs.filter(
    (r) =>
      (!filters.app || r.app === filters.app) &&
      (!filters.network || r.network === filters.network) &&
      (!filters.buildRef || r.buildRef === filters.buildRef),
  );
  const byTest = groupRunsByTest(scopedRuns);

  const views: TestCaseView[] = [];

  for (const testCase of scopedCases) {
    const history = byTest.get(testKey(testCase.app, testCase.testId)) ?? [];
    // A later run on another release says nothing about the current one.
    const latestRun =
      history.find((r) => otherRelease(r, release) === undefined) ?? history[0] ?? null;
    views.push({
      testCase,
      latestRun,
      latestResult: latestRun ? displayResult(latestRun, release) : 'unknown',
      latestOtherRelease: latestRun ? otherRelease(latestRun, release) : undefined,
      runCount: history.length,
      history,
    });
  }

  views.sort((a, b) => a.testCase.testId.localeCompare(b.testCase.testId, undefined, { numeric: true }));
  return views;
}

/** Apply the test-scope filters (tier, category, result, implStatus, search). */
export function applyFilters(views: TestCaseView[], filters: Filters): TestCaseView[] {
  const search = filters.search.trim().toLowerCase();
  return views.filter((v) => {
    if (filters.tier && v.testCase.tier !== filters.tier) return false;
    if (filters.category && v.testCase.category !== filters.category) return false;
    if (filters.tag && !v.testCase.tags.includes(filters.tag)) return false;
    if (filters.result !== 'any' && v.latestResult !== filters.result) return false;
    if (filters.implStatus !== 'any' && v.testCase.implStatus !== filters.implStatus) return false;
    if (search) {
      const hay = `${v.testCase.testId} ${v.testCase.title}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

/** Build the tier × category matrix from a set of views. */
export function buildMatrix(views: TestCaseView[]): {
  tiers: Tier[];
  categories: Category[];
  cells: Map<string, MatrixCell>;
} {
  const tiers = new Set<Tier>();
  const categories = new Set<Category>();
  const cells = new Map<string, MatrixCell>();

  for (const v of views) {
    const { tier, category } = v.testCase;
    if (!tier || !category) continue;
    tiers.add(tier);
    categories.add(category);
    const key = `${tier} ${category}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = { tier, category, total: 0, counts: emptyResultCounts() };
      cells.set(key, cell);
    }
    cell.total += 1;
    cell.counts[v.latestResult] += 1;
  }

  return {
    tiers: [...tiers].sort(byKnownOrder(TIER_ORDER)),
    categories: [...categories].sort(byKnownOrder(CATEGORY_ORDER)),
    cells,
  };
}

export function matrixKey(tier: Tier, category: Category): string {
  return `${tier} ${category}`;
}

/**
 * Compute the headline summary counts from the (run-scope-filtered) views.
 * Run-derived stats are flattened from each view's history, so the views are
 * the single source of truth — no need to re-thread the scoped run list.
 */
export function buildSummary(views: TestCaseView[]): Summary {
  const resultCounts = emptyResultCounts();
  const implCounts: Record<ImplStatus, number> = {
    implemented: 0,
    builder: 0,
    mock: 0,
    'sdk-only': 0,
    'not-implemented': 0,
    unknown: 0,
  };
  let totalRuns = 0;
  const builds = new Set<string>();
  const networks = new Set<string>();
  let lastRunAt: number | null = null;

  for (const v of views) {
    resultCounts[v.latestResult] += 1;
    implCounts[v.testCase.implStatus] += 1;
    for (const r of v.history) {
      totalRuns += 1;
      if (r.buildRef) builds.add(r.buildRef);
      if (r.network) networks.add(r.network);
      if (r.executedAt && (lastRunAt === null || r.executedAt > lastRunAt)) lastRunAt = r.executedAt;
    }
  }

  return {
    totalCases: views.length,
    totalRuns,
    resultCounts,
    implCounts,
    lastRunAt,
    distinctBuilds: builds.size,
    distinctNetworks: networks.size,
  };
}

/** Drop every filter except the app, which scopes the whole page. */
export function clearFilters(filters: Filters): Filters {
  return { ...EMPTY_FILTERS, app: filters.app };
}

/** Union runs by document id, newest first. Runs cannot change or be deleted,
 *  so no response ever removes one. */
export function mergeRuns(prev: TestRun[], incoming: TestRun[]): TestRun[] {
  const byId = new Map(prev.map((r) => [r.documentId, r]));
  for (const r of incoming) byId.set(r.documentId, r);
  return [...byId.values()].sort((a, b) => compareLatest(b, a));
}
