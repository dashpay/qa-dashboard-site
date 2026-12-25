import { describe, expect, it } from 'vitest';
import { demoPastSessions, demoRuns, demoSessions } from './demo';
import { recordedRuns, sessionState } from './sessions';

describe('demo sessions', () => {
  it('shows a current test, a tier claim and an expired session, relative to now', () => {
    for (const now of [1_700_000_000_000, 1_900_000_000_000]) {
      const sessions = demoSessions(now);
      const live = sessions.filter((s) => sessionState(s, now) === 'live');
      expect(live.filter((s) => s.currentTestId)).toHaveLength(1);
      expect(live.filter((s) => s.tier && !s.currentTestId)).toHaveLength(1);
      expect(sessions.filter((s) => sessionState(s, now) === 'expired')).toHaveLength(1);
    }
  });
});

describe('demo history for the timeline', () => {
  const DAY = 24 * 60 * 60_000;

  it('has ended sessions across six months, each with the results it recorded', () => {
    const now = 1_800_000_000_000;
    const past = demoPastSessions(now);
    const runs = demoRuns(now);
    expect(past.every((s) => s.status !== 'active')).toBe(true);
    expect(past.some((s) => s.status === 'abandoned')).toBe(true);
    expect(Math.max(...past.map((s) => now - s.startedAt!))).toBeGreaterThan(120 * DAY);
    for (const session of past) {
      expect(session.heartbeatAt!).toBeGreaterThan(session.startedAt!);
      const recorded = recordedRuns(session, runs);
      expect(recorded.length).toBeGreaterThan(0);
      expect(recorded.every((r) => r.executedAt <= session.heartbeatAt!)).toBe(true);
    }
  });

  it('is the same at any time, apart from where it is placed', () => {
    const shape = (now: number) =>
      demoRuns(now).map((r) => [r.documentId, r.testId, r.result, r.sessionId]);
    expect(shape(1_700_000_000_000)).toEqual(shape(1_900_000_000_000));
    const ids = demoRuns(0).map((r) => r.documentId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
