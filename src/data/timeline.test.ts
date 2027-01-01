import { describe, expect, it } from 'vitest';
import type { TestRun, TestSession } from '../sdk/types';
import { createRelease, NO_RELEASE } from './release';
import {
  buildTimeline,
  DEFAULT_RANGE,
  LONGEST_RANGE_MS,
  position,
  RANGES,
  rangeOf,
  repeatPasses,
  segmentHeights,
  timelineTicks,
  timelineWindow,
} from './timeline';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Local noon, so the tests read the same in every time zone. */
const NOON = new Date(2026, 11, 24, 12, 0, 0).getTime();
const OFFSET = -new Date(NOON).getTimezoneOffset() * MIN;

let seq = 0;
const run = (at: number, extra: Partial<TestRun> = {}): TestRun => ({
  documentId: `r${String(++seq).padStart(4, '0')}`,
  testId: 'A-1',
  result: 'pass',
  network: 'testnet',
  buildRef: 'b1',
  app: 'AppX',
  executedAt: at,
  raw: {},
  ...extra,
});

const session = (
  id: string,
  from: number,
  to: number,
  extra: Partial<TestSession> = {},
): TestSession => ({
  documentId: id,
  ownerId: 'alice',
  agent: `agent-${id}`,
  app: 'AppX',
  network: 'testnet',
  buildRef: 'b1',
  status: 'completed',
  ttlMinutes: 30,
  plannedCount: 1,
  startedAt: from,
  heartbeatAt: to,
  ...extra,
});

const day = timelineWindow(rangeOf('1d'), NOON, OFFSET);
const build = (runs: TestRun[], sessions: TestSession[] = [], apps = ['AppX']) =>
  buildTimeline(runs, sessions, day, apps, NOON, NOON, repeatPasses(runs, NO_RELEASE));

describe('ranges', () => {
  it('offers the five periods, longest first', () => {
    expect(RANGES.map((r) => r.label)).toEqual([
      '6 months',
      '30 days',
      '7 days',
      '3 days',
      '1 day',
    ]);
    expect(RANGES.map((r) => (r.binMs * r.bins) / DAY)).toEqual([184, 30, 7, 3, 1]);
    expect(LONGEST_RANGE_MS).toBe(184 * DAY);
  });

  it('falls back to the default for an unknown id', () => {
    expect(rangeOf('nonsense').id).toBe(DEFAULT_RANGE);
    expect(rangeOf(null).id).toBe(DEFAULT_RANGE);
  });
});

describe('timelineWindow', () => {
  it('ends with the step that holds now, on a round local time', () => {
    const window = timelineWindow(rangeOf('1d'), NOON + 7 * MIN, OFFSET);
    expect(window.end).toBe(NOON + 15 * MIN);
    expect(window.end - window.start).toBe(DAY);
  });

  it('does not move while now stays inside one step', () => {
    const a = timelineWindow(rangeOf('3d'), NOON + 1, OFFSET);
    const b = timelineWindow(rangeOf('3d'), NOON + 59 * MIN, OFFSET);
    expect(a).toEqual(b);
  });

  it('starts the steps of whole days at local midnight', () => {
    const window = timelineWindow(rangeOf('6mo'), NOON, OFFSET);
    const end = new Date(window.end);
    expect([end.getHours(), end.getMinutes()]).toEqual([0, 0]);
  });
});

describe('repeatPasses', () => {
  const release = createRelease([], new Map(), null);
  const repeats = (runs: TestRun[]) => {
    const ids = repeatPasses(runs, release);
    return runs.map((r) => ids.has(r.documentId));
  };

  it('marks a pass whose previous result was a pass, in any input order', () => {
    const runs = [run(NOON), run(NOON - HOUR), run(NOON - 2 * HOUR)];
    expect(repeats(runs)).toEqual([true, true, false]);
  });

  it('does not mark a pass that follows another kind of result', () => {
    const runs = [
      run(NOON - 3 * HOUR),
      run(NOON - 2 * HOUR, { result: 'fail' }),
      run(NOON - HOUR),
      run(NOON),
    ];
    expect(repeats(runs)).toEqual([false, false, false, true]);
  });

  it('never marks a result that is not a pass', () => {
    expect(repeats([run(NOON - HOUR), run(NOON, { result: 'blocked' })])).toEqual([false, false]);
  });

  it('keeps tests apart, also when two apps share an id', () => {
    const runs = [
      run(NOON - 2 * HOUR),
      run(NOON - HOUR, { testId: 'A-2' }),
      run(NOON, { app: 'AppY' }),
    ];
    expect(repeats(runs)).toEqual([false, false, false]);
  });

  it('compares a pass only with results on the same release family', () => {
    const runs = [
      run(NOON - 4 * HOUR, { buildRef: '5.1.0' }),
      run(NOON - 3 * HOUR, { buildRef: '5.2.0-dev.1' }),
      run(NOON - 2 * HOUR, { buildRef: '5.1.1', result: 'fail' }),
      run(NOON - HOUR, { buildRef: '5.2.0-dev.2' }),
    ];
    expect(repeats(runs)).toEqual([false, false, false, true]);
  });
});

describe('buildTimeline', () => {
  it('puts each result in the step of its time, newest first', () => {
    const early = run(NOON - 3 * HOUR);
    const first = run(NOON - 3 * HOUR + 2 * MIN, { result: 'fail' });
    const later = run(NOON - 3 * HOUR + 14 * MIN);
    const next = run(NOON - 3 * HOUR + 15 * MIN);
    const { lanes, total, peak } = build([early, first, later, next]);
    expect(total).toBe(4);
    expect(peak).toBe(3);
    expect(lanes[0].bins.map((b) => b.runs.map((r) => r.documentId))).toEqual([
      [later.documentId, first.documentId, early.documentId],
      [next.documentId],
    ]);
    expect(lanes[0].bins[0].counts).toMatchObject({ pass: 2, 'pass-again': 0, fail: 1 });
    expect(lanes[0].counts).toMatchObject({ pass: 2, 'pass-again': 1, fail: 1 });
    expect(lanes[0].bins[0].start).toBe(NOON - 3 * HOUR);
    expect(lanes[0].bins[0].end).toBe(NOON - 3 * HOUR + 15 * MIN);
  });

  it('counts a pass as a repeat of one from before the window', () => {
    const { lanes } = build([run(day.start - DAY), run(NOON - HOUR)]);
    expect(lanes[0].counts).toMatchObject({ pass: 0, 'pass-again': 1 });
  });

  it('takes the first instant of the window and leaves out its end', () => {
    const { total, lanes } = build([
      run(day.start),
      run(day.start - 1),
      run(day.end),
      run(day.end - 1),
    ]);
    expect(total).toBe(2);
    expect(lanes[0].bins.map((b) => b.index)).toEqual([0, 95]);
  });

  it('keeps the given apps in order, with an empty lane for a quiet one', () => {
    const { lanes } = build([run(NOON - HOUR, { app: 'AppY' })], [], ['AppX', 'AppY']);
    expect(lanes.map((l) => [l.app, l.total])).toEqual([
      ['AppX', 0],
      ['AppY', 1],
    ]);
  });

  it('adds a lane for an app outside the catalog, and one for results without an app', () => {
    const { lanes } = build([
      run(NOON - HOUR, { app: 'Stray' }),
      run(NOON - HOUR, { app: undefined }),
    ]);
    expect(lanes.map((l) => l.app)).toEqual(['AppX', '', 'Stray']);
  });

  it('clips a session to the window and drops one that ended before it', () => {
    const { lanes } = build(
      [],
      [
        session('before', day.start - 3 * HOUR, day.start - 2 * HOUR),
        session('across', day.start - HOUR, day.start + HOUR),
        session('inside', NOON - 2 * HOUR, NOON - HOUR),
      ],
    );
    expect(lanes[0].spans.map((s) => [s.session.documentId, s.from, s.to])).toEqual([
      ['across', day.start, day.start + HOUR],
      ['inside', NOON - 2 * HOUR, NOON - HOUR],
    ]);
  });

  it('draws a held session up to now and an expired one to its last renewal', () => {
    const held = session('held', NOON - 20 * MIN, NOON - 5 * MIN, { status: 'active' });
    const lapsed = session('lapsed', NOON - 5 * HOUR, NOON - 4 * HOUR, { status: 'active' });
    const { lanes } = build([], [held, lapsed]);
    expect(lanes[0].spans.map((s) => [s.session.documentId, s.state, s.to])).toEqual([
      ['lapsed', 'expired', NOON - 4 * HOUR],
      ['held', 'live', NOON],
    ]);
  });

  it('puts sessions that overlap on separate rows', () => {
    const { lanes } = build(
      [],
      [
        session('a', NOON - 6 * HOUR, NOON - 4 * HOUR),
        session('b', NOON - 5 * HOUR, NOON - 3 * HOUR),
        session('c', NOON - 2 * HOUR, NOON - HOUR),
      ],
    );
    expect(lanes[0].spans.map((s) => [s.session.documentId, s.row])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 0],
    ]);
    expect(lanes[0].rows).toBe(2);
  });

  it('never uses more than three rows of sessions', () => {
    const many = Array.from({ length: 6 }, (_, i) =>
      session(`s${i}`, NOON - 3 * HOUR, NOON - HOUR),
    );
    const { lanes } = build([], many);
    expect(lanes[0].rows).toBe(3);
    expect(Math.max(...lanes[0].spans.map((s) => s.row))).toBe(2);
  });

  it('leaves out a session without a start time', () => {
    const { lanes } = build([], [session('odd', NOON, NOON, { startedAt: undefined })]);
    expect(lanes[0].spans).toHaveLength(0);
  });
});

describe('segmentHeights', () => {
  const sum = (heights: number[]) => heights.reduce((a, b) => a + b, 0);

  it('is proportional to the tallest bar', () => {
    expect(segmentHeights([0, 0, 0, 0, 20], 40, 48)).toEqual([0, 0, 0, 0, 24]);
    expect(segmentHeights([0, 0, 0, 0, 40], 40, 48)).toEqual([0, 0, 0, 0, 48]);
  });

  it('keeps one failure among hundreds of passes visible', () => {
    const heights = segmentHeights([1, 0, 0, 0, 499], 500, 48);
    expect(heights[0]).toBe(3);
    // Both parts and the gap between them fit the bar.
    expect(sum(heights) + 2).toBe(48);
  });

  it('fits a full bar of five kinds, gaps included', () => {
    const heights = segmentHeights([1, 1, 1, 1, 996], 1000, 48);
    expect(heights.slice(0, 4)).toEqual([3, 3, 3, 3]);
    expect(sum(heights) + 4 * 2).toBe(48);
  });

  it('draws nothing for an empty step', () => {
    expect(segmentHeights([0, 0, 0, 0, 0], 10, 48)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('timelineTicks', () => {
  it('marks every third hour of a day, naming midnight by its date', () => {
    const ticks = timelineTicks(day, 'en-US');
    expect(ticks).toHaveLength(8);
    expect(ticks.every((t) => t.at >= day.start && t.at < day.end)).toBe(true);
    expect(ticks.map((t) => new Date(t.at).getHours())).toEqual([15, 18, 21, 0, 3, 6, 9, 12]);
    expect(ticks[3].label).toBe('Dec 24');
  });

  it('marks each day of a week', () => {
    const ticks = timelineTicks(timelineWindow(rangeOf('7d'), NOON, OFFSET), 'en-US');
    expect(ticks).toHaveLength(7);
    expect(ticks[ticks.length - 1].label).toBe('Thu, Dec 24');
  });

  it('marks the Mondays of thirty days', () => {
    const ticks = timelineTicks(timelineWindow(rangeOf('30d'), NOON, OFFSET), 'en-US');
    expect(ticks.map((t) => new Date(t.at).getDay())).toEqual([1, 1, 1, 1]);
  });

  it('marks the first of each month of six months, with the year in January', () => {
    const window = timelineWindow(rangeOf('6mo'), new Date(2027, 1, 10, 12).getTime(), OFFSET);
    const ticks = timelineTicks(window, 'en-US');
    expect(ticks.map((t) => t.label)).toEqual(['Sep', 'Oct', 'Nov', 'Dec', 'Jan 2027', 'Feb']);
  });
});

describe('position', () => {
  it('is a percentage across the window', () => {
    expect(position(day, day.start)).toBe(0);
    expect(position(day, day.start + 6 * HOUR)).toBe(25);
    expect(position(day, day.end)).toBe(100);
  });
});
