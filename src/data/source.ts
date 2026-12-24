// Binds the store's data needs to one configured contract.

import type { AppConfig } from '../config';
import {
  fetchAdmins,
  fetchLookups,
  fetchRunsByOwner,
  fetchRunsForTest,
  fetchSessions,
  fetchTestCases,
  scanTestRuns,
  supportsSessions,
} from '../sdk/documents';
import type { QaSource } from './qaStore';

export function createSource(config: AppConfig): QaSource {
  return {
    fetchLookups: () => fetchLookups(config),
    fetchCases: (lookups) => fetchTestCases(config, lookups),
    fetchAllRuns: (lookups) => scanTestRuns(config, lookups),
    fetchRunsByOwner: (owner, from, lookups) => fetchRunsByOwner(config, owner, from, lookups),
    fetchRunsForTest: (testId, lookups, app) => fetchRunsForTest(config, testId, lookups, app),
    supportsSessions: () => supportsSessions(config),
    fetchSessions: (lookups) => fetchSessions(config, lookups),
    fetchAdmins: () => fetchAdmins(config),
  };
}
