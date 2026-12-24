import { describe, expect, it } from 'vitest';
import { demoSessions } from './demo';
import { sessionState } from './sessions';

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
