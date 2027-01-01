import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  buildTimeline,
  emptyCounts,
  position,
  RANGES,
  rangeOf,
  repeatPasses,
  segmentHeights,
  STACK,
  TIMELINE_LABEL,
  timelineTicks,
  timelineWindow,
  type Bin,
  type Lane,
  type RangeId,
  type ResultCounts,
  type SessionSpan,
} from '../data/timeline';
import { SESSION_STATE_LABEL, type SessionState } from '../data/sessions';
import type { Release } from '../data/release';
import type { TestCase, TestRun, TestSession } from '../sdk/types';
import { formatSpan } from '../format';
import { readParam, writeParams } from '../url';
import { TimelineDetail } from './TimelineDetail';

const BAR_HEIGHT = 48;
const RANGE_LS_KEY = 'qa-dashboard.timelineRange';

/** The period of a link, else the one last looked at. */
function startingRange(): RangeId {
  const linked = readParam('range');
  if (linked) return rangeOf(linked).id;
  try {
    return rangeOf(localStorage.getItem(RANGE_LS_KEY)).id;
  } catch {
    return rangeOf(null).id;
  }
}
const SESSION_ROW = 14;

export type TimelineSelection =
  { kind: 'bin'; app: string; start: number } | { kind: 'session'; id: string };

/** How a session is drawn: still held, finished, or let go. */
function spanKind(state: SessionState): 'live' | 'done' | 'lapsed' {
  if (state === 'live' || state === 'unknown') return 'live';
  return state === 'completed' ? 'done' : 'lapsed';
}

interface Props {
  runs: TestRun[];
  cases: TestCase[];
  /** Every loaded session, of any status. */
  sessions: TestSession[];
  /** Apps in the order their lanes are shown. */
  apps: string[];
  /** Tells the release family of a run's build. */
  release: Release;
  /** Whether the contract has sessions at all. */
  sessionsSupported: boolean;
  sessionsStatus: 'idle' | 'loading' | 'ready' | 'error';
  historyComplete: boolean;
  /** Block time leases are judged by. */
  chainNow: number | undefined;
  identityOf: (ownerId: string) => string;
  onOpenTest: (app: string, testId: string) => void;
}

interface Hover {
  left: number;
  top: number;
  title: string;
  sub: string;
  counts?: ResultCounts;
}

/** Device time, refreshed every minute: the period shown ends with it. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function countsText(counts: ResultCounts): string {
  return STACK.filter((r) => counts[r] > 0)
    .map((r) => `${counts[r]} ${TIMELINE_LABEL[r].toLowerCase()}`)
    .join(', ');
}

/** Everything recorded over a period: results per app in steps of time, with
 *  the sessions they were recorded in. */
export function Timeline({
  runs,
  cases,
  sessions,
  apps,
  release,
  sessionsSupported,
  sessionsStatus,
  historyComplete,
  chainNow,
  identityOf,
  onOpenTest,
}: Props) {
  const [rangeId, setRangeId] = useState<RangeId>(startingRange);
  const [selection, setSelection] = useState<TimelineSelection | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const now = useNow();

  // Where the chart is wider than the screen, start at the newest end.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (scroller) scroller.scrollLeft = scroller.scrollWidth;
  }, [rangeId]);

  const range = rangeOf(rangeId);
  const window_ = useMemo(
    () => timelineWindow(range, now, -new Date(now).getTimezoneOffset() * 60_000),
    [range, now],
  );
  const repeats = useMemo(() => repeatPasses(runs, release), [runs, release]);
  const timeline = useMemo(
    () => buildTimeline(runs, sessions, window_, apps, now, chainNow, repeats),
    [runs, sessions, window_, apps, now, chainNow, repeats],
  );
  const ticks = useMemo(() => timelineTicks(window_), [window_]);

  const totals = useMemo(() => {
    const counts = emptyCounts();
    for (const lane of timeline.lanes) for (const r of STACK) counts[r] += lane.counts[r];
    return counts;
  }, [timeline]);
  const sessionCount = timeline.lanes.reduce((sum, lane) => sum + lane.spans.length, 0);
  const activeApps = timeline.lanes.filter((lane) => lane.total > 0).length;

  const onRange = (id: RangeId) => {
    setRangeId(id);
    setSelection(null);
    setHover(null);
    writeParams({ range: id });
    try {
      localStorage.setItem(RANGE_LS_KEY, id);
    } catch {
      /* not remembered */
    }
  };

  const selectedBin =
    selection?.kind === 'bin'
      ? timeline.lanes
          .find((lane) => lane.app === selection.app)
          ?.bins.find((bin) => bin.start === selection.start)
      : undefined;
  const openBin =
    selection?.kind === 'bin' && selectedBin ? { app: selection.app, bin: selectedBin } : null;
  const selectedSpan =
    selection?.kind === 'session'
      ? timeline.lanes
          .flatMap((lane) => lane.spans)
          .find((s) => s.session.documentId === selection.id)
      : undefined;

  /** Place the readout above the mark, inside the chart's frame. */
  const show = (target: HTMLElement, details: Omit<Hover, 'left' | 'top'>) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const frame = wrap.getBoundingClientRect();
    const mark = target.getBoundingClientRect();
    const middle = mark.left + mark.width / 2 - frame.left;
    setHover({
      ...details,
      left: Math.min(Math.max(middle, 110), Math.max(110, frame.width - 110)),
      top: mark.top - frame.top,
    });
  };

  const nowAt = position(window_, now);

  return (
    <section className="timeline" aria-labelledby="timeline-title">
      <h2 className="section-title" id="timeline-title">
        Testing timeline
      </h2>
      <p className="section-hint">
        Every result recorded in the period, for all apps. Each bar is {range.binLabel} of results
        {sessionsSupported && <>; the thin lines above the bars are test sessions</>}. Click a bar
        {sessionsSupported && <> or a session</>} for what it holds. A light green pass is of a test
        that was already green on that release.
      </p>

      <div className="tl-controls">
        <div className="tl-ranges" role="group" aria-label="Period">
          <span className="tl-ranges-label">Last</span>
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              className="tl-range"
              aria-pressed={r.id === rangeId}
              onClick={() => onRange(r.id)}
            >
              {r.label}
            </button>
          ))}
        </div>
        <p className="tl-summary" role="status">
          <strong>{plural(timeline.total, 'result')}</strong>
          {activeApps > 0 && <> in {plural(activeApps, 'app')}</>}
          {sessionsSupported && sessionsStatus === 'ready' && (
            <> · {plural(sessionCount, 'session')}</>
          )}
          {sessionsSupported && sessionsStatus === 'loading' && <> · loading sessions…</>}
          {sessionsSupported && sessionsStatus === 'error' && (
            <strong className="sync-failed"> · past sessions could not be read</strong>
          )}
          {!historyComplete && <strong className="sync-failed"> · history incomplete</strong>}
        </p>
      </div>

      <ul className="tl-legend" aria-label="Legend">
        {STACK.filter((r) => r !== 'unknown' || totals.unknown > 0).map((r) => (
          <li key={r}>
            <span className={`tl-key tl-seg-${r}`} />
            {TIMELINE_LABEL[r]} <span className="muted">{totals[r].toLocaleString()}</span>
          </li>
        ))}
        {sessionsSupported && (
          <>
            <li className="tl-legend-gap">
              <span className="tl-key-line tl-span-live" />
              Session, live
            </li>
            <li>
              <span className="tl-key-line tl-span-done" />
              completed
            </li>
            <li>
              <span className="tl-key-line tl-span-lapsed" />
              abandoned or expired
            </li>
          </>
        )}
      </ul>

      <div className="tl-wrap" ref={wrapRef}>
        <div className="tl-scroll" ref={scrollRef}>
          <div className="tl-chart">
            {timeline.lanes.map((lane) => (
              <LaneRow
                key={lane.app}
                lane={lane}
                peak={timeline.peak}
                bins={range.bins}
                ticks={ticks.map((t) => position(window_, t.at))}
                nowAt={nowAt}
                sessionRows={sessionsSupported ? Math.max(1, lane.rows) : 0}
                selection={selection}
                onSelect={setSelection}
                onShow={show}
                onHide={() => setHover(null)}
                toPercent={(at) => position(window_, at)}
              />
            ))}
            <div className="tl-lane tl-axis" aria-hidden="true">
              <div />
              <div className="tl-axis-ticks">
                {ticks.map((tick) => {
                  const at = position(window_, tick.at);
                  return (
                    at < 95 && (
                      <span key={tick.at} className="tl-tick" style={{ left: `${at}%` }}>
                        {tick.label}
                      </span>
                    )
                  );
                })}
              </div>
            </div>
          </div>
        </div>
        {hover && (
          <div
            className="tl-tooltip"
            style={{ left: hover.left, top: hover.top }}
            role="presentation"
          >
            <strong>{hover.title}</strong>
            <span className="muted">{hover.sub}</span>
            {hover.counts && (
              <span className="tl-tooltip-rows">
                {STACK.filter((r) => hover.counts![r] > 0).map((r) => (
                  <span key={r}>
                    <span className={`tl-key-line tl-seg-${r}`} />
                    <strong>{hover.counts![r]}</strong> {TIMELINE_LABEL[r].toLowerCase()}
                  </span>
                ))}
              </span>
            )}
          </div>
        )}
      </div>

      {timeline.total === 0 && (
        <p className="tl-empty muted">Nothing was recorded in the last {range.label}.</p>
      )}
      {timeline.total > 0 && (
        <p className="tl-scale muted">
          All apps share one scale: the tallest bar holds {plural(timeline.peak, 'result')}. A
          result of any kind is always drawn, however few there are. The blue line is now; times are
          local.
        </p>
      )}

      <TimelineDetail
        bin={openBin}
        span={selectedSpan ?? null}
        runs={runs}
        repeats={repeats}
        cases={cases}
        sessions={sessions}
        identityOf={identityOf}
        onOpenTest={onOpenTest}
        onClose={() => setSelection(null)}
      />
    </section>
  );
}

interface LaneProps {
  lane: Lane;
  peak: number;
  bins: number;
  /** Positions of the gridlines, in percent. */
  ticks: number[];
  nowAt: number;
  sessionRows: number;
  selection: TimelineSelection | null;
  onSelect: (selection: TimelineSelection | null) => void;
  onShow: (target: HTMLElement, details: Omit<Hover, 'left' | 'top'>) => void;
  onHide: () => void;
  toPercent: (at: number) => number;
}

function LaneRow({
  lane,
  peak,
  bins,
  ticks,
  nowAt,
  sessionRows,
  selection,
  onSelect,
  onShow,
  onHide,
  toPercent,
}: LaneProps) {
  const name = lane.app || 'No app';
  const selectedStart =
    selection?.kind === 'bin' && selection.app === lane.app ? selection.start : null;
  // One stop per lane for the Tab key: the open bar, else the newest.
  const tabStop =
    lane.bins.find((b) => b.start === selectedStart) ?? lane.bins[lane.bins.length - 1];

  /** Left and right move along the lane's bars. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[at + (event.key === 'ArrowLeft' ? -1 : 1)];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  const describeBin = (bin: Bin) => ({
    title: plural(bin.runs.length, 'result'),
    sub: `${name} · ${formatSpan(bin.start, bin.end)}`,
    counts: bin.counts,
  });
  const describeSpan = (span: SessionSpan) => ({
    title: span.session.agent,
    sub: `${SESSION_STATE_LABEL[span.state]} session · ${formatSpan(span.from, span.to)}`,
  });

  return (
    <div className="tl-lane">
      <div className="tl-lane-label">
        <strong title={name}>{name}</strong>
        <span className="muted">{plural(lane.total, 'result')}</span>
      </div>
      <div className="tl-plot">
        {ticks.map((at) => (
          <span key={at} className="tl-grid" style={{ left: `${at}%` }} />
        ))}
        <span className="tl-now" style={{ left: `${nowAt}%` }} />

        {sessionRows > 0 && (
          <div className="tl-sessions" style={{ height: sessionRows * SESSION_ROW }}>
            {lane.spans.map((span) => {
              const left = toPercent(span.from);
              const details = describeSpan(span);
              return (
                <button
                  key={span.session.documentId}
                  type="button"
                  className={`tl-span tl-span-${spanKind(span.state)}`}
                  style={{
                    left: `${left}%`,
                    width: `${toPercent(span.to) - left}%`,
                    top: span.row * SESSION_ROW,
                  }}
                  aria-label={`${details.title}, ${details.sub}`}
                  aria-pressed={
                    selection?.kind === 'session' && selection.id === span.session.documentId
                  }
                  onClick={() => onSelect({ kind: 'session', id: span.session.documentId })}
                  onPointerEnter={(e) => onShow(e.currentTarget, details)}
                  onPointerLeave={onHide}
                  onFocus={(e) => onShow(e.currentTarget, details)}
                  onBlur={onHide}
                />
              );
            })}
          </div>
        )}

        <div
          className="tl-bars"
          style={{ height: BAR_HEIGHT }}
          role="group"
          aria-label={`${name}: results over time. Left and right arrows move between bars.`}
          onKeyDown={onKeyDown}
        >
          {lane.bins.map((bin) => {
            const heights = segmentHeights(
              STACK.map((r) => bin.counts[r]),
              peak,
              BAR_HEIGHT,
            );
            const details = describeBin(bin);
            return (
              <button
                key={bin.index}
                type="button"
                className="tl-bin"
                style={{ left: `${(bin.index / bins) * 100}%`, width: `${100 / bins}%` }}
                tabIndex={bin === tabStop ? 0 : -1}
                aria-label={`${details.sub}: ${details.title}, ${countsText(bin.counts)}`}
                aria-pressed={bin.start === selectedStart}
                onClick={() =>
                  onSelect(
                    bin.start === selectedStart
                      ? null
                      : { kind: 'bin', app: lane.app, start: bin.start },
                  )
                }
                onPointerEnter={(e) => onShow(e.currentTarget, details)}
                onPointerLeave={onHide}
                onFocus={(e) => onShow(e.currentTarget, details)}
                onBlur={onHide}
              >
                <span className="tl-bar">
                  {STACK.map(
                    (r, i) =>
                      heights[i] > 0 && (
                        <span
                          key={r}
                          className={`tl-seg tl-seg-${r}`}
                          style={{ height: heights[i] }}
                        />
                      ),
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
