import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AppConfig } from './config';
import { isConfigured, loadConfig } from './config';
import { resetConnections } from './sdk/client';
import { useQaData } from './data/useQaData';
import { useRelease } from './data/useRelease';
import { isDemoContract } from './data/demo';
import { watchChainStale } from './data/chainStale';
import { bindSelection, toggleSelection, type Selection } from './data/selection';
import {
  applyFilters,
  buildMatrix,
  buildSummary,
  buildViews,
  deriveFilterOptions,
  EMPTY_FILTERS,
  type Filters,
} from './data/compute';
import {
  buildClaims,
  orderSessions,
  scopeTestIds,
  sessionProgress,
  sessionState,
  testKey,
} from './data/sessions';
import { runsLoaded } from './data/qaStore';
import { identityName, truncateMiddle } from './format';
import { readParam, writeParams } from './url';
import { Timeline } from './components/Timeline';
import { ActiveRuns, type ActiveRun } from './components/ActiveRuns';
import { SummaryCounts } from './components/SummaryCounts';
import { StatusMatrix } from './components/StatusMatrix';
import { FilterBar } from './components/Filters';
import { TestList } from './components/TestList';
import { RunHistory } from './components/RunHistory';
import { SettingsPanel } from './components/SettingsPanel';
import { RefreshMode } from './components/RefreshMode';

const APP_LS_KEY = 'qa-dashboard.lastApp';

/** Deep link: ?test=CORE-05&app=SwiftExampleApp */
function linkedSelection(): Selection | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const testId = params.get('test');
    return testId ? { testId, app: params.get('app') } : null;
  } catch {
    return null;
  }
}

const NO_CLAIMS = new Map<string, never[]>();

type View = 'dashboard' | 'timeline';

/** Deep link: ?view=timeline&range=7d */
function linkedView(): View {
  return readParam('view') === 'timeline' ? 'timeline' : 'dashboard';
}

/** Whether the block shown has grown old, rechecked as time passes. */
function useChainStale(chainNow: number | undefined): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => watchChainStale(chainNow, setStale, document), [chainNow]);
  return stale;
}

function rememberApp(app: string) {
  try {
    localStorage.setItem(APP_LS_KEY, app);
  } catch {
    /* not remembered */
  }
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configVersion, setConfigVersion] = useState(0);
  const [selected, setSelected] = useState<Selection | null>(linkedSelection);
  const [view, setView] = useState<View>(linkedView);
  const [filters, setFilters] = useState<Filters>(() => {
    const linked = linkedSelection()?.app;
    if (linked) return { ...EMPTY_FILTERS, app: linked };
    try {
      const stored = localStorage.getItem(APP_LS_KEY);
      return stored ? { ...EMPTY_FILTERS, app: stored } : EMPTY_FILTERS;
    } catch {
      return EMPTY_FILTERS;
    }
  });

  useEffect(() => {
    let cancelled = false;
    loadConfig().then((c) => {
      if (!cancelled) setConfig(c);
    });
    return () => {
      cancelled = true;
    };
  }, [configVersion]);

  const onApplySettings = useCallback(() => {
    resetConnections();
    setConfig(null);
    setConfigVersion((v) => v + 1);
  }, []);

  const {
    status,
    error,
    cases,
    runs,
    historyComplete,
    sessionsSupported,
    sessions,
    chainNow,
    admins,
    coverage,
    updatedAt,
    refreshFailed,
    reload,
    refreshRuns,
    refreshTest,
    loadSessionHistory,
    sessionHistory,
    sessionHistoryStatus,
    refreshing,
    ownerNames,
    autoRefresh,
    setAutoRefresh,
    stream,
  } = useQaData(config);

  const onView = useCallback((next: View) => {
    setView(next);
    writeParams({ view: next === 'timeline' ? next : null, range: null });
  }, []);

  // Past sessions are read only for the timeline, from the first time it is shown.
  useEffect(() => {
    if (view === 'timeline') loadSessionHistory();
  }, [view, loadSessionHistory]);
  // The SDK remembers the nodes it stopped using, so a load that failed because
  // none was left would fail again on the same connection.
  const onRetry = useCallback(() => {
    resetConnections();
    reload();
  }, [reload]);
  // `testKey` of every row being refreshed.
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const ready = status === 'ready';

  const showNote = useCallback((note: string) => {
    setRefreshNote(note);
    window.setTimeout(() => setRefreshNote(null), 4000);
  }, []);

  const onRefreshTest = useCallback(
    async (app: string | undefined, testId: string) => {
      const key = testKey(app, testId);
      setPendingKeys((keys) => new Set(keys).add(key));
      try {
        await refreshTest(testId, app);
      } catch {
        showNote('refresh failed');
      } finally {
        setPendingKeys((keys) => new Set([...keys].filter((k) => k !== key)));
      }
    },
    [refreshTest, showNote],
  );

  const onRefreshRuns = useCallback(async () => {
    const { added, complete } = await refreshRuns();
    if (!complete) showNote('refresh failed');
    else showNote(added > 0 ? `+${added} new run${added === 1 ? '' : 's'}` : 'up to date');
  }, [refreshRuns, showNote]);

  const onSelectApp = useCallback((app: string) => {
    setFilters((f) => (f.app === app ? f : { ...f, app }));
    setSelected((cur) => (cur?.app === app ? cur : null));
    rememberApp(app);
  }, []);

  const options = useMemo(
    () => (ready ? deriveFilterOptions(cases, runs) : null),
    [ready, cases, runs],
  );

  // When apps are known, ensure the selected app is valid; fall back to the
  // first available app (never "all"). The open test follows the shown app.
  useEffect(() => {
    if (!options || options.apps.length === 0) return;
    const current = filters.app;
    const app = current && options.apps.includes(current) ? current : options.apps[0];
    if (app !== current) {
      setFilters((f) => ({ ...f, app }));
      rememberApp(app);
    }
    setSelected((cur) => bindSelection(cur, app));
  }, [options, filters.app]);

  const release = useRelease(runs, ready && config !== null && !isDemoContract(config.contractId));

  const views = useMemo(() => {
    if (!ready) return [];
    return buildViews(
      cases,
      runs,
      { app: filters.app, network: filters.network, buildRef: filters.buildRef },
      release,
    );
  }, [ready, cases, runs, filters.app, filters.network, filters.buildRef, release]);

  const summary = useMemo(() => buildSummary(views), [views]);
  const matrix = useMemo(() => buildMatrix(views), [views]);
  const filtered = useMemo(() => applyFilters(views, filters), [views, filters]);

  const selectedView =
    views.find(
      (v) =>
        v.testCase.testId === selected?.testId &&
        (selected.app === null || v.testCase.app === selected.app),
    ) ?? null;
  const selectedKey = selectedView
    ? testKey(selectedView.testCase.app, selectedView.testCase.testId)
    : null;

  // Tests of the shown app, which a description can refer to by id.
  const testTitles = useMemo(
    () => new Map(views.map((v) => [v.testCase.testId, v.testCase.title])),
    [views],
  );
  const onOpenTest = useCallback(
    (testId: string) => setSelected((cur) => ({ testId, app: cur?.app ?? null })),
    [],
  );

  const identityOf = useCallback(
    (ownerId: string) => identityName(ownerId, ownerNames, admins),
    [ownerNames, admins],
  );

  // A contract without sessions shows no session UI at all.
  const liveSessions = sessionsSupported === true;

  const claims = useMemo(
    () =>
      buildClaims(sessions, runs, cases, {
        now: chainNow,
        network: filters.network,
        buildRef: filters.buildRef,
        runsLoaded: (session) => runsLoaded(coverage, session, chainNow),
      }),
    [sessions, runs, cases, chainNow, filters.network, filters.buildRef, coverage],
  );

  const activeRuns = useMemo<ActiveRun[]>(
    () =>
      orderSessions(sessions, chainNow).map((session) => ({
        session,
        state: sessionState(session, chainNow),
        progress: runsLoaded(coverage, session, chainNow)
          ? sessionProgress(session, runs, scopeTestIds(session, cases))
          : null,
        identity: identityOf(session.ownerId),
      })),
    [sessions, chainNow, coverage, runs, cases, identityOf],
  );

  // Past sessions, with the active ones as last read: those are the newer.
  const allSessions = useMemo(() => {
    const byId = new Map(sessionHistory.map((s) => [s.documentId, s]));
    for (const session of sessions) byId.set(session.documentId, session);
    return [...byId.values()];
  }, [sessionHistory, sessions]);

  const sessionsById = useMemo(
    () => new Map(allSessions.map((s) => [s.documentId, s])),
    [allSessions],
  );

  /** Open a test from the timeline: its app becomes the one shown. */
  const onOpenTestOf = useCallback((app: string, testId: string) => {
    setFilters((f) => (f.app === app ? f : { ...f, app }));
    rememberApp(app);
    setSelected({ testId, app });
  }, []);

  const chainStale = useChainStale(chainNow);

  const onSelectCell = useCallback((tier: Filters['tier'], category: Filters['category']) => {
    setFilters((f) =>
      f.tier === tier && f.category === category
        ? { ...f, tier: null, category: null }
        : { ...f, tier, category },
    );
  }, []);

  const configured = config !== null && isConfigured(config);

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <h1>Dash Platform QA Dashboard</h1>
          {config && (
            <p className="brand-sub">
              <span className="chip">{config.network}</span>
              {config.contractId ? (
                <span className="chip mono" title={config.contractId}>
                  {truncateMiddle(config.contractId, 6, 6)}
                </span>
              ) : (
                <span className="chip warn">no contract configured</span>
              )}
              <span className="read-only-tag" title="v1 is read-only — no signing or wallet">
                read-only
              </span>
            </p>
          )}
        </div>
        <div className="header-actions">
          {view === 'dashboard' && options && options.apps.length > 0 && (
            <label className="app-scope">
              <span>App</span>
              <select
                value={filters.app ?? ''}
                onChange={(e) => onSelectApp(e.target.value)}
                aria-label="Application"
              >
                {options.apps.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
          )}
          {configured && ready && (
            <button
              type="button"
              className="link-button"
              onClick={onRefreshRuns}
              disabled={refreshing}
            >
              ↻ Refresh
            </button>
          )}
        </div>
      </header>

      {config === null && <p className="status-line">Loading configuration…</p>}

      {config !== null && (
        <SettingsPanel config={config} onApply={onApplySettings} startOpen={!configured} />
      )}

      {configured && ready && (
        <nav className="view-tabs" aria-label="Screens">
          {(['dashboard', 'timeline'] as const).map((name) => (
            <button
              key={name}
              type="button"
              className="view-tab"
              aria-current={view === name ? 'page' : undefined}
              onClick={() => onView(name)}
            >
              {name === 'dashboard' ? 'Dashboard' : 'Timeline'}
            </button>
          ))}
        </nav>
      )}

      {configured && (
        <main className="app-main">
          {status === 'loading' && (
            <p className="status-line">
              Connecting to <strong>{config!.network}</strong> and verifying proofs…
            </p>
          )}

          {status === 'error' && error && (
            <div className="error-box" role="alert">
              <strong>Couldn’t load data.</strong>
              <p>{error.message}</p>
              <p className="muted">
                Check the contract id and network, then try again. The contract must exist on the
                selected network and expose <code>{config!.testCaseDocumentType}</code> /{' '}
                <code>{config!.testRunDocumentType}</code> document types.
              </p>
              <button type="button" className="primary" onClick={onRetry}>
                Retry
              </button>
            </div>
          )}

          {ready && options && (
            <>
              <div className="sync-bar">
                <span role="status">
                  {updatedAt === undefined
                    ? 'Not fully updated yet'
                    : `Last updated ${new Date(updatedAt).toLocaleTimeString()}`}
                  {refreshFailed && <strong className="sync-failed"> · refresh failed</strong>}
                </span>
                {autoRefresh && stream && <RefreshMode stream={stream} />}
                <label className="switch">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={autoRefresh}
                    onChange={(e) => setAutoRefresh(e.target.checked)}
                  />
                  Auto-refresh
                </label>
              </div>

              {liveSessions && view === 'dashboard' && (
                <ActiveRuns
                  runs={activeRuns}
                  now={chainNow}
                  chainStale={chainStale}
                  onSelectApp={onSelectApp}
                />
              )}

              {view === 'timeline' && (
                <Timeline
                  runs={runs}
                  cases={cases}
                  sessions={allSessions}
                  apps={options.apps}
                  release={release}
                  sessionsSupported={liveSessions}
                  sessionsStatus={sessionHistoryStatus}
                  historyComplete={historyComplete}
                  chainNow={chainNow}
                  identityOf={identityOf}
                  onOpenTest={onOpenTestOf}
                />
              )}

              {view === 'dashboard' && (
                <>
                  <SummaryCounts summary={summary} currentFamily={release.current} />

                  <h2 className="section-title">Status matrix — tier × category</h2>
                  <p className="section-hint">
                    Each cell shows the number of test cases and a breakdown of their{' '}
                    <em>latest</em> result.
                    {release.current && (
                      <>
                        {' '}
                        Green is a pass on {release.current}, the current release;{' '}
                        <span className="pass-other-text">purple</span> passed only on another one.
                      </>
                    )}{' '}
                    Click a cell to filter the list below.
                  </p>
                  <StatusMatrix
                    tiers={matrix.tiers}
                    categories={matrix.categories}
                    cells={matrix.cells}
                    currentFamily={release.current}
                    onSelect={onSelectCell}
                    selected={{ tier: filters.tier, category: filters.category }}
                  />

                  <h2 className="section-title">Test cases</h2>
                  <FilterBar
                    filters={filters}
                    options={options}
                    currentFamily={release.current}
                    onChange={setFilters}
                    resultCount={filtered.length}
                    totalCount={views.length}
                    onRefresh={onRefreshRuns}
                    refreshing={refreshing}
                    refreshNote={refreshNote}
                  />
                  <div className="list-wrap">
                    <TestList
                      views={filtered}
                      selectedKey={selectedKey}
                      onSelect={(app, testId) => setSelected((cur) => toggleSelection(cur, app, testId))}
                      onRefreshTest={onRefreshTest}
                      pendingKeys={pendingKeys}
                      claims={liveSessions ? claims : NO_CLAIMS}
                      identityOf={identityOf}
                    />
                  </div>

                  <p className="data-footnote muted">
                    Loaded {cases.length} test cases and {runs.length} runs
                    {!historyComplete && <strong className="sync-failed"> · history incomplete</strong>}
                  </p>
                </>
              )}
            </>
          )}
        </main>
      )}

      {selectedView && (
        <>
          <div className="drawer-scrim" onClick={() => setSelected(null)} />
          <RunHistory
            // A new test starts at the top of the drawer.
            key={selectedKey}
            view={selectedView}
            release={release}
            identityOf={identityOf}
            claims={(liveSessions && selectedKey && claims.get(selectedKey)) || []}
            sessions={sessionsById}
            tests={testTitles}
            onOpenTest={onOpenTest}
            onClose={() => setSelected(null)}
          />
        </>
      )}

      <footer className="app-footer muted">
        Read-only view of the on-chain <code>dash-qa</code> contract · built with the Evo SDK
        (proof-verified)
      </footer>
    </div>
  );
}
