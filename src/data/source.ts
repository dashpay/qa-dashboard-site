// Binds the store's data needs to one configured contract.

import type { AppConfig } from '../config';
import {
  fetchAdmins,
  fetchLookups,
  fetchRunsByOwner,
  fetchRunsForTest,
  fetchSessionHistory,
  fetchSessions,
  fetchTestCases,
  scanTestRuns,
  supportsSessions,
} from '../sdk/documents';
import type { Pacer } from '../sdk/pacer';
import type { QaSource } from './qaStore';

/** `pacer` overrides the page's shared request budget, for tests. */
export function createSource(config: AppConfig, pacer?: Pacer): QaSource {
  const read = (signal: AbortSignal) => ({ signal, pacer });
  return {
    fetchLookups: (signal) => fetchLookups(config, read(signal)),
    fetchCases: (lookups, signal) => fetchTestCases(config, lookups, read(signal)),
    fetchAllRuns: (lookups, signal) => scanTestRuns(config, lookups, read(signal)),
    fetchRunsByOwner: (owner, from, lookups, signal) =>
      fetchRunsByOwner(config, owner, from, lookups, read(signal)),
    fetchRunsForTest: (testId, lookups, app, signal) =>
      fetchRunsForTest(config, testId, lookups, app, read(signal)),
    supportsSessions: (signal) => supportsSessions(config, read(signal)),
    fetchSessions: (lookups, signal) => fetchSessions(config, lookups, read(signal)),
    fetchSessionHistory: (since, lookups, signal) =>
      fetchSessionHistory(config, since, lookups, read(signal)),
    fetchAdmins: (signal) => fetchAdmins(config, read(signal)),
  };
}
