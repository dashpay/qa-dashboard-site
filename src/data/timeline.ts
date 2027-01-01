// The results recorded over a period, in equal steps of time per app, with the
// sessions that ran beside them. Pure: the component only draws what this says.

import { RECORDED_LABEL, type RunResult, type TestRun, type TestSession } from '../sdk/types';
import { groupRunsByTest } from './compute';
import type { Release } from './release';
import { compareLatest, sessionState, type SessionState } from './sessions';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type RangeId = '6mo' | '30d' | '7d' | '3d' | '1d';

export interface Range {
  id: RangeId;
  label: string;
  /** Length of one step, and what to call it. */
  binMs: number;
  binLabel: string;
  bins: number;
}

/** Longest first. Every range has about ninety steps, so a bar stays wide
 *  enough to click. */
export const RANGES: readonly Range[] = [
  { id: '6mo', label: '6 months', binMs: 2 * DAY, binLabel: '2 days', bins: 92 },
  { id: '30d', label: '30 days', binMs: 8 * HOUR, binLabel: '8 hours', bins: 90 },
  { id: '7d', label: '7 days', binMs: 2 * HOUR, binLabel: '2 hours', bins: 84 },
  { id: '3d', label: '3 days', binMs: HOUR, binLabel: '1 hour', bins: 72 },
  { id: '1d', label: '1 day', binMs: 15 * MINUTE, binLabel: '15 minutes', bins: 96 },
];

export const DEFAULT_RANGE: RangeId = '7d';

/** The longest period shown: sessions older than this are never read. */
export const LONGEST_RANGE_MS = Math.max(...RANGES.map((r) => r.binMs * r.bins));

export function rangeOf(id: string | null | undefined): Range {
  return RANGES.find((r) => r.id === id) ?? RANGES.find((r) => r.id === DEFAULT_RANGE)!;
}

/** A result as the timeline counts it: `pass-again` is a pass of a test that
 *  was already green. */
export type TimelineResult = RunResult | 'pass-again';

/** Results from the baseline up: a failure sits where it cannot be missed, and
 *  a pass that changed nothing sits on top. */
export const STACK: readonly TimelineResult[] = [
  'fail',
  'blocked',
  'skipped',
  'unknown',
  'pass',
  'pass-again',
];

export const TIMELINE_LABEL: Record<TimelineResult, string> = {
  ...RECORDED_LABEL,
  pass: 'New pass',
  'pass-again': 'Pass again',
};

export type ResultCounts = Record<TimelineResult, number>;

export function emptyCounts(): ResultCounts {
  return { pass: 0, 'pass-again': 0, fail: 0, blocked: 0, skipped: 0, unknown: 0 };
}

/**
 * Document ids of the passes whose test was already green: its previous result
 * on the same release family was a pass too. A pass on another family is not
 * green for this one, so the first pass on a new family is not among them.
 */
export function repeatPasses(runs: TestRun[], release: Release): Set<string> {
  const repeats = new Set<string>();
  for (const history of groupRunsByTest(runs).values()) {
    const previous = new Map<string | null, RunResult>();
    for (const run of history.reverse()) {
      const family = release.familyOf(run.buildRef);
      if (run.result === 'pass' && previous.get(family) === 'pass') repeats.add(run.documentId);
      previous.set(family, run.result);
    }
  }
  return repeats;
}

export function timelineResult(run: TestRun, repeats: ReadonlySet<string>): TimelineResult {
  return repeats.has(run.documentId) ? 'pass-again' : run.result;
}

export interface TimelineWindow {
  range: Range;
  /** Inclusive. */
  start: number;
  /** Exclusive: the end of the step that holds `now`. */
  end: number;
}

/**
 * The period ending with the step that holds `now`. Steps start on round local
 * times (the hour, midnight), so they stay put as time passes.
 * `utcOffsetMs` is local time minus UTC.
 */
export function timelineWindow(range: Range, now: number, utcOffsetMs: number): TimelineWindow {
  const end = (Math.floor((now + utcOffsetMs) / range.binMs) + 1) * range.binMs - utcOffsetMs;
  return { range, start: end - range.bins * range.binMs, end };
}

export interface Bin {
  index: number;
  start: number;
  end: number;
  /** Newest first. */
  runs: TestRun[];
  counts: ResultCounts;
}

export interface SessionSpan {
  session: TestSession;
  state: SessionState;
  /** Its time inside the window. */
  from: number;
  to: number;
  /** Sessions that overlap in time are drawn on separate rows. */
  row: number;
}

export interface Lane {
  app: string;
  total: number;
  counts: ResultCounts;
  /** The steps that hold a result, oldest first. */
  bins: Bin[];
  spans: SessionSpan[];
  rows: number;
}

export interface Timeline {
  window: TimelineWindow;
  lanes: Lane[];
  /** The most results in one step of one lane. */
  peak: number;
  total: number;
}

const MAX_SESSION_ROWS = 3;

/** When a session started and when it was last heard of. */
export function sessionTimes(
  session: TestSession,
  state: SessionState,
  now: number,
): { from: number; to: number } | null {
  if (session.startedAt === undefined) return null;
  const held = state === 'live' || state === 'unknown';
  const to = held ? now : (session.heartbeatAt ?? session.startedAt);
  return { from: session.startedAt, to: Math.max(to, session.startedAt) };
}

function packSpans(spans: SessionSpan[], pad: number): number {
  spans.sort((a, b) => a.from - b.from || a.to - b.to);
  const ends: number[] = [];
  for (const span of spans) {
    let row = ends.findIndex((end) => end + pad <= span.from);
    if (row < 0) row = ends.length < MAX_SESSION_ROWS ? ends.length : MAX_SESSION_ROWS - 1;
    ends[row] = Math.max(ends[row] ?? 0, span.to);
    span.row = row;
  }
  return ends.length;
}

/**
 * One lane per app: every app of `apps`, so lanes stay where they are when the
 * period changes, then any other app a result or session names.
 *
 * `now` is device time, where the window ends. `chainNow` is block time, which
 * leases are judged by. `repeats` comes from `repeatPasses` over every run, not
 * only those in the window.
 */
export function buildTimeline(
  runs: TestRun[],
  sessions: TestSession[],
  window: TimelineWindow,
  apps: string[],
  now: number,
  chainNow: number | undefined,
  repeats: ReadonlySet<string>,
): Timeline {
  const { start, end, range } = window;
  const lanes = new Map<string, Lane>();
  const bins = new Map<string, Map<number, Bin>>();
  const laneOf = (app: string | undefined): Lane => {
    const key = app ?? '';
    let lane = lanes.get(key);
    if (!lane) {
      lane = { app: key, total: 0, counts: emptyCounts(), bins: [], spans: [], rows: 0 };
      lanes.set(key, lane);
      bins.set(key, new Map());
    }
    return lane;
  };
  for (const app of apps) laneOf(app);

  let total = 0;
  for (const run of runs) {
    if (run.executedAt < start || run.executedAt >= end) continue;
    const lane = laneOf(run.app);
    const index = Math.floor((run.executedAt - start) / range.binMs);
    const laneBins = bins.get(lane.app)!;
    let bin = laneBins.get(index);
    if (!bin) {
      const binStart = start + index * range.binMs;
      bin = {
        index,
        start: binStart,
        end: binStart + range.binMs,
        runs: [],
        counts: emptyCounts(),
      };
      laneBins.set(index, bin);
    }
    bin.runs.push(run);
    const result = timelineResult(run, repeats);
    bin.counts[result] += 1;
    lane.counts[result] += 1;
    lane.total += 1;
    total += 1;
  }

  for (const session of sessions) {
    const state = sessionState(session, chainNow);
    const times = sessionTimes(session, state, now);
    if (!times || times.to < start || times.from >= end) continue;
    laneOf(session.app).spans.push({
      session,
      state,
      from: Math.max(times.from, start),
      to: Math.min(times.to, end),
      row: 0,
    });
  }

  let peak = 0;
  for (const lane of lanes.values()) {
    lane.bins = [...bins.get(lane.app)!.values()].sort((a, b) => a.index - b.index);
    for (const bin of lane.bins) {
      bin.runs.sort((a, b) => compareLatest(b, a));
      peak = Math.max(peak, bin.runs.length);
    }
    lane.rows = packSpans(lane.spans, range.binMs / 2);
  }

  const known = new Set(apps);
  const extra = [...lanes.keys()].filter((app) => !known.has(app)).sort();
  return {
    window,
    lanes: [...apps, ...extra].map((app) => lanes.get(app)!),
    peak,
    total,
  };
}

/**
 * Heights of a bar's parts in pixels, in the order of `counts`. A part that
 * holds anything is at least `min` tall, so one failure among hundreds of
 * passes still shows; the largest parts give way when that would not fit.
 */
export function segmentHeights(
  counts: number[],
  peak: number,
  height: number,
  min = 3,
  gap = 2,
): number[] {
  const shown = counts.filter((c) => c > 0).length;
  if (shown === 0 || peak <= 0) return counts.map(() => 0);
  const room = height - gap * (shown - 1);
  const heights = counts.map((c) => (c > 0 ? Math.max(min, Math.round((c / peak) * room)) : 0));
  let excess = heights.reduce((sum, h) => sum + h, 0) - room;
  while (excess > 0) {
    const tallest = heights.indexOf(Math.max(...heights));
    if (heights[tallest] <= min) break;
    const cut = Math.min(excess, heights[tallest] - min);
    heights[tallest] -= cut;
    excess -= cut;
  }
  return heights;
}

export interface Tick {
  at: number;
  label: string;
}

/** Round local times across the window, labelled as coarsely as the range allows. */
export function timelineTicks(window: TimelineWindow, locale?: string): Tick[] {
  const { start, end, range } = window;
  const ticks: Tick[] = [];
  const date = (d: Date, options: Intl.DateTimeFormatOptions) =>
    d.toLocaleDateString(locale, options);
  const cursor = new Date(start);

  if (range.id === '1d' || range.id === '3d') {
    const step = range.id === '1d' ? 3 : 12;
    cursor.setHours(cursor.getHours() - (cursor.getHours() % step), 0, 0, 0);
    if (cursor.getTime() < start) cursor.setHours(cursor.getHours() + step);
    for (; cursor.getTime() < end; cursor.setHours(cursor.getHours() + step)) {
      const label =
        cursor.getHours() === 0
          ? date(cursor, { month: 'short', day: 'numeric' })
          : cursor.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
      ticks.push({ at: cursor.getTime(), label });
    }
    return ticks;
  }

  cursor.setHours(0, 0, 0, 0);
  if (range.id === '6mo') {
    cursor.setDate(1);
    if (cursor.getTime() < start) cursor.setMonth(cursor.getMonth() + 1);
    for (; cursor.getTime() < end; cursor.setMonth(cursor.getMonth() + 1)) {
      const options: Intl.DateTimeFormatOptions =
        cursor.getMonth() === 0 ? { month: 'short', year: 'numeric' } : { month: 'short' };
      ticks.push({ at: cursor.getTime(), label: date(cursor, options) });
    }
    return ticks;
  }

  if (cursor.getTime() < start) cursor.setDate(cursor.getDate() + 1);
  const weekly = range.id === '30d';
  // Weeks are marked on their Monday.
  while (weekly && cursor.getDay() !== 1) cursor.setDate(cursor.getDate() + 1);
  for (; cursor.getTime() < end; cursor.setDate(cursor.getDate() + (weekly ? 7 : 1))) {
    const options: Intl.DateTimeFormatOptions = weekly
      ? { month: 'short', day: 'numeric' }
      : { weekday: 'short', month: 'short', day: 'numeric' };
    ticks.push({ at: cursor.getTime(), label: date(cursor, options) });
  }
  return ticks;
}

/** Where a time falls across the window, as a percentage. */
export function position(window: TimelineWindow, at: number): number {
  return ((at - window.start) / (window.end - window.start)) * 100;
}
