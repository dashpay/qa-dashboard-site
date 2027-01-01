import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestRun, TestSession } from '../sdk/types';
import { Timeline } from './Timeline';
import { TimelineDetail } from './TimelineDetail';
import { NO_RELEASE } from '../data/release';
import { buildTimeline, rangeOf, repeatPasses, timelineWindow } from '../data/timeline';

const HOUR = 3_600_000;
const NOON = new Date(2026, 11, 24, 12, 0, 0).getTime();

const run = (id: string, at: number, extra: Partial<TestRun> = {}): TestRun => ({
  documentId: id,
  testId: 'A-1',
  result: 'pass',
  network: 'testnet',
  buildRef: 'b1',
  app: 'AppX',
  ownerId: 'alice',
  executedAt: at,
  raw: {},
  ...extra,
});

const session: TestSession = {
  documentId: 's1',
  ownerId: 'alice',
  agent: 'opus/ios-a',
  app: 'AppX',
  network: 'testnet',
  buildRef: 'b1',
  status: 'completed',
  ttlMinutes: 30,
  plannedCount: 2,
  testIds: ['A-1', 'A-2'],
  startedAt: NOON - 3 * HOUR,
  heartbeatAt: NOON - 2 * HOUR,
  note: 'Finished the identity tests.',
};

const cases = [
  {
    documentId: 'c1',
    testId: 'A-1',
    title: 'First test',
    tier: null,
    layer: null,
    category: null,
    tags: [],
    implStatus: 'unknown' as const,
    app: 'AppX',
    raw: {},
  },
];

const runs = [
  run('r1', NOON - 150 * 60_000, { sessionId: 's1' }),
  run('r2', NOON - 140 * 60_000, { result: 'fail', sessionId: 's1', notes: 'Timed out.' }),
  run('r3', NOON - 20 * HOUR, { app: 'AppY', result: 'blocked', testId: 'B-9' }),
];

const shared = {
  runs,
  cases,
  sessions: [session],
  identityOf: (id: string) => `id:${id}`,
  onOpenTest: () => {},
};

const render = (props: Partial<Parameters<typeof Timeline>[0]> = {}) =>
  renderToStaticMarkup(
    <Timeline
      {...shared}
      apps={['AppX', 'AppY']}
      release={NO_RELEASE}
      sessionsSupported
      sessionsStatus="ready"
      historyComplete
      chainNow={NOON}
      {...props}
    />,
  );

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Timeline', () => {
  it('offers the five periods and starts on seven days', () => {
    const html = render();
    const pressed = [
      ...html.matchAll(/class="tl-range" aria-pressed="(true|false)">([^<]+)</g),
    ].map((m) => [m[2], m[1]]);
    expect(pressed).toEqual([
      ['6 months', 'false'],
      ['30 days', 'false'],
      ['7 days', 'true'],
      ['3 days', 'false'],
      ['1 day', 'false'],
    ]);
  });

  it('shows one lane per app, a bar per step with results, and the session', () => {
    const html = render();
    expect(html).toContain('3 results</strong> in 2 apps · 1 session');
    expect(html.match(/class="tl-lane-label"/g)).toHaveLength(2);
    expect(html.match(/class="tl-bin"/g)).toHaveLength(2);
    // Both results of the session fall in one two-hour step.
    expect(html).toMatch(/aria-label="AppX · [^"]*: 2 results, 1 fail, 1 new pass"/);
    expect(html).toMatch(/aria-label="AppY · [^"]*: 1 result, 1 blocked"/);
    expect(html).toMatch(
      /class="tl-span tl-span-done"[^>]*aria-label="opus\/ios-a, Completed session/,
    );
  });

  it('draws a pass of a test that was already green in its own colour', () => {
    const html = render({ runs: [run('p1', NOON - 150 * 60_000), run('p2', NOON - 140 * 60_000)] });
    expect(html).toMatch(/aria-label="AppX · [^"]*: 2 results, 1 new pass, 1 pass again"/);
    expect(html).toContain('class="tl-seg tl-seg-pass"');
    expect(html).toContain('class="tl-seg tl-seg-pass-again"');
  });

  it('draws no session row or legend on a contract without sessions', () => {
    const html = render({ sessionsSupported: false, sessions: [] });
    expect(html).not.toContain('tl-sessions');
    expect(html).not.toContain('Session, live');
    expect(html).not.toContain('session');
  });

  it('says when past sessions are loading or could not be read', () => {
    expect(render({ sessionsStatus: 'loading' })).toContain('loading sessions');
    expect(render({ sessionsStatus: 'error' })).toContain('past sessions could not be read');
  });

  it('opens on the period last looked at', () => {
    vi.stubGlobal('localStorage', { getItem: () => '1d', setItem: () => {} });
    expect(render()).toContain('aria-pressed="true">1 day<');
  });

  it('says when nothing was recorded, and when the history is incomplete', () => {
    const html = render({ runs: [], historyComplete: false });
    expect(html).toContain('Nothing was recorded in the last 7 days');
    expect(html).toContain('history incomplete');
  });
});

describe('TimelineDetail', () => {
  const window = timelineWindow(rangeOf('7d'), NOON, 0);
  const repeats = repeatPasses(runs, NO_RELEASE);
  const timeline = buildTimeline(runs, [session], window, ['AppX', 'AppY'], NOON, NOON, repeats);
  const detail = (props: Partial<Parameters<typeof TimelineDetail>[0]>) =>
    renderToStaticMarkup(
      <TimelineDetail bin={null} span={null} {...shared} repeats={repeats} onClose={() => {}} {...props} />,
    );

  it('shows nothing until something is picked', () => {
    expect(detail({})).toBe('');
  });

  it('lists the results of a bar, newest first, each under its test', () => {
    const html = detail({ bin: { app: 'AppX', bin: timeline.lanes[0].bins[0] } });
    expect(html).toContain('All 2');
    expect(html).toContain('Fail 1');
    expect(html.indexOf('Timed out.')).toBeGreaterThan(-1);
    expect(html.indexOf('Timed out.')).toBeLessThan(html.lastIndexOf('First test'));
    expect(html).toContain('class="test-ref"');
    expect(html).toContain('agent opus/ios-a');
  });

  it('names a pass of a test that was already green', () => {
    const passes = [run('p1', NOON - 150 * 60_000), run('p2', NOON - 140 * 60_000)];
    const again = repeatPasses(passes, NO_RELEASE);
    const { lanes } = buildTimeline(passes, [], window, ['AppX'], NOON, NOON, again);
    const html = detail({ bin: { app: 'AppX', bin: lanes[0].bins[0] }, repeats: again });
    expect(html).toContain('New pass 1');
    expect(html).toContain('Pass again 1');
    expect(html).toContain('title="Pass again"');
  });

  it('shows a test outside the catalog without a link', () => {
    const html = detail({ bin: { app: 'AppY', bin: timeline.lanes[1].bins[0] } });
    expect(html).toContain('<code title="Not in the test catalog">B-9</code>');
    expect(html).not.toContain('class="test-ref"');
  });

  it('describes a session and lists what it recorded', () => {
    const html = detail({ span: timeline.lanes[0].spans[0] });
    expect(html).toContain('opus/ios-a');
    expect(html).toContain('Completed session');
    expect(html).toContain('1 of 2 planned');
    expect(html).toContain('1h 00m 00s');
    expect(html).toContain('Finished the identity tests.');
    expect(html).toContain('All 2');
  });
});
