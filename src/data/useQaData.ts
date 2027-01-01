import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AppConfig } from '../config';
import { isConfigured } from '../config';
import { resolveOwnerNames } from '../sdk/documents';
import { openQaEvents } from '../sdk/events';
import { isDemoContract } from './demo';
import { createQaStore, type QaState, type QaStore } from './qaStore';
import { createRefresher, type Refresher } from './refresher';
import { createSource } from './source';
import type { StreamState } from './stream';

const AUTO_REFRESH_LS_KEY = 'qa-dashboard.autoRefresh';

const IDLE: QaState = {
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

export interface UseQaDataResult extends QaState {
  /** Start over, with a loading state. For a load that failed. */
  reload: () => void;
  /** Full scan of runs and catalog, merged into what is shown. */
  refreshRuns: () => Promise<{ added: number; complete: boolean }>;
  /** Re-fetch one test's runs (in one app, when given) and merge them in. */
  refreshTest: (testId: string, app?: string | null) => Promise<void>;
  /** Start reading past sessions; they are kept current from then on. */
  loadSessionHistory: () => void;
  /** True while a manual refresh is in flight. */
  refreshing: boolean;
  /** Resolved owner id → DPNS username (only ids that have a name). */
  ownerNames: Map<string, string>;
  autoRefresh: boolean;
  setAutoRefresh: (on: boolean) => void;
  /** The event stream; null when there is none to follow (the demo). */
  stream: StreamState | null;
}

function storedAutoRefresh(): boolean {
  try {
    return localStorage.getItem(AUTO_REFRESH_LS_KEY) !== 'off';
  } catch {
    return true;
  }
}

/**
 * Load the dash-qa data set for the given config and keep it current while the
 * page is visible. Starts over whenever the contract id / network changes.
 */
export function useQaData(config: AppConfig | null): UseQaDataResult {
  const [store, setStore] = useState<QaStore | null>(null);
  const [nonce, setNonce] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [ownerNames, setOwnerNames] = useState<Map<string, string>>(new Map());
  const [autoRefresh, setAutoRefreshState] = useState(storedAutoRefresh);
  const [stream, setStream] = useState<StreamState | null>(null);
  const refresherRef = useRef<Refresher | null>(null);
  // Owner ids we've already tried to resolve (so nameless owners aren't re-queried).
  const ownerTriedRef = useRef<Set<string>>(new Set());
  /** Ends the name lookups of the contract/network that is being left. */
  const namesRef = useRef(new AbortController());

  const key = config ? `${config.network}|${config.devnetName ?? ''}|${config.contractId}` : '';

  useEffect(() => {
    // New contract/network → drop resolved owner names and the attempted set.
    setOwnerNames(new Map());
    ownerTriedRef.current = new Set();

    if (!config || !isConfigured(config)) {
      setStore(null);
      return;
    }
    namesRef.current = new AbortController();
    const names = namesRef.current;
    const next = createQaStore(createSource(config));
    setStore(next);
    void next.load();
    return () => {
      names.abort();
      next.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);

  const subscribe = useCallback(
    (listener: () => void) => store?.subscribe(listener) ?? (() => {}),
    [store],
  );
  const getState = useCallback(() => store?.getState() ?? IDLE, [store]);
  const state = useSyncExternalStore(subscribe, getState);
  const ready = state.status === 'ready';

  const autoRefreshRef = useRef(autoRefresh);
  autoRefreshRef.current = autoRefresh;

  useEffect(() => {
    if (!store || !ready || !config) return;
    const refresher = createRefresher({
      store,
      openEvents: isDemoContract(config.contractId)
        ? undefined
        : (sessions, from, signal) => openQaEvents(config, sessions, from, { signal }),
      isVisible: () => document.visibilityState === 'visible',
      onStream: setStream,
    });
    refresherRef.current = refresher;
    refresher.setEnabled(autoRefreshRef.current);
    const onVisibility = () => refresher.visibilityChanged();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      refresher.dispose();
      refresherRef.current = null;
      setStream(null);
    };
    // A store belongs to one config.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, ready]);

  const setAutoRefresh = useCallback((on: boolean) => {
    setAutoRefreshState(on);
    refresherRef.current?.setEnabled(on);
    try {
      localStorage.setItem(AUTO_REFRESH_LS_KEY, on ? 'on' : 'off');
    } catch {
      /* not remembered */
    }
  }, []);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const refreshRuns = useCallback(async () => {
    if (!store) return { added: 0, complete: true };
    setRefreshing(true);
    try {
      const added = await store.reconcile();
      return { added, complete: !store.getState().refreshFailed };
    } finally {
      setRefreshing(false);
    }
  }, [store]);

  const refreshTest = useCallback(
    async (testId: string, app?: string | null) => {
      await store?.refreshTest(testId, app ?? undefined);
    },
    [store],
  );

  const loadSessionHistory = useCallback(() => {
    void store?.loadSessionHistory();
  }, [store]);

  // Resolve DPNS names for any run or session owners we haven't tried yet.
  useEffect(() => {
    if (!config || !ready) return;
    const ids = new Set<string>();
    for (const r of state.runs) if (r.ownerId) ids.add(r.ownerId);
    for (const s of state.sessions) if (s.ownerId) ids.add(s.ownerId);
    for (const s of state.sessionHistory) if (s.ownerId) ids.add(s.ownerId);
    const todo = [...ids].filter((id) => !ownerTriedRef.current.has(id));
    if (todo.length === 0) return;
    todo.forEach((id) => ownerTriedRef.current.add(id));

    const { signal } = namesRef.current;
    resolveOwnerNames(config, todo, { signal }).then(
      (resolved) => {
        // A different contract/network since we asked: these names don't apply.
        if (signal.aborted || resolved.size === 0) return;
        setOwnerNames((prev) => new Map([...prev, ...resolved]));
      },
      () => {
        // Aborted; a lookup that merely fails leaves that id without a name.
      },
    );
  }, [config, ready, state.runs, state.sessions, state.sessionHistory]);

  return {
    ...state,
    reload,
    refreshRuns,
    refreshTest,
    loadSessionHistory,
    refreshing,
    ownerNames,
    autoRefresh,
    setAutoRefresh,
    stream,
  };
}
