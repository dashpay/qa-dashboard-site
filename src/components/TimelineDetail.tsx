import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Bin, SessionSpan } from '../data/timeline';
import {
  emptyCounts,
  STACK,
  TIMELINE_LABEL,
  timelineResult,
  type TimelineResult,
} from '../data/timeline';
import {
  compareLatest,
  recordedRuns,
  scopeLabel,
  scopeTestIds,
  SESSION_STATE_LABEL,
  sessionProgress,
} from '../data/sessions';
import { NO_RELEASE } from '../data/release';
import type { TestCase, TestRun, TestSession } from '../sdk/types';
import { formatElapsed, formatSpan, formatTimestamp, truncateMiddle } from '../format';
import { RunItem } from './RunItem';
import { InlineText } from './Prose';

/** Results shown before the rest has to be asked for. */
const PAGE = 50;

interface Props {
  bin: { app: string; bin: Bin } | null;
  span: SessionSpan | null;
  runs: TestRun[];
  /** Document ids of the passes of a test that was already green. */
  repeats: ReadonlySet<string>;
  cases: TestCase[];
  sessions: TestSession[];
  identityOf: (ownerId: string) => string;
  onOpenTest: (app: string, testId: string) => void;
  onClose: () => void;
}

/** What the clicked bar or session holds. */
export function TimelineDetail({ bin, span, runs, cases, sessions, ...shared }: Props) {
  const sessionsById = useMemo(() => new Map(sessions.map((s) => [s.documentId, s])), [sessions]);
  /** Titles of each app's tests, by test id. */
  const titles = useMemo(() => {
    const byApp = new Map<string, Map<string, string>>();
    for (const c of cases) {
      const app = c.app ?? '';
      let tests = byApp.get(app);
      if (!tests) byApp.set(app, (tests = new Map()));
      tests.set(c.testId, c.title);
    }
    return byApp;
  }, [cases]);

  if (bin) {
    return (
      <Panel
        // A new bar starts with every result shown and none filtered out.
        key={`${bin.app} ${bin.bin.start}`}
        title={bin.app || 'No app'}
        subtitle={formatSpan(bin.bin.start, bin.bin.end)}
        results={bin.bin.runs}
        sessionsById={sessionsById}
        titles={titles}
        {...shared}
      />
    );
  }

  if (span) {
    const { session, state } = span;
    const recorded = recordedRuns(session, runs).sort((a, b) => compareLatest(b, a));
    const progress = sessionProgress(session, runs, scopeTestIds(session, cases));
    const last = session.heartbeatAt ?? session.startedAt;
    return (
      <Panel
        key={session.documentId}
        title={session.agent}
        subtitle={`${SESSION_STATE_LABEL[state]} session`}
        results={recorded}
        sessionsById={sessionsById}
        titles={titles}
        {...shared}
      >
        <dl className="meta-grid tl-session-meta">
          <Fact label="App" value={session.app} />
          <Fact
            label="Recorded by"
            value={shared.identityOf(session.ownerId)}
            title={session.ownerId}
          />
          <Fact
            label="Build"
            value={truncateMiddle(session.buildRef, 12, 8)}
            title={session.buildRef}
            mono
          />
          <Fact label="Network" value={session.network} />
          <Fact label="Scope" value={scopeLabel(session)} />
          <Fact label="Done" value={`${progress.done} of ${progress.planned} planned`} />
          <Fact label="Started" value={formatTimestamp(session.startedAt)} />
          <Fact
            label={state === 'live' || state === 'unknown' ? 'Last renewed' : 'Last written'}
            value={formatTimestamp(last)}
          />
          {session.startedAt !== undefined && last !== undefined && (
            <Fact label="Lasted" value={formatElapsed(last - session.startedAt)} />
          )}
          {session.device && <Fact label="Device" value={session.device} />}
          {session.currentTestId && <Fact label="Last test" value={session.currentTestId} mono />}
        </dl>
        {session.note && (
          <p className="run-notes tl-session-note">
            <InlineText text={session.note} />
          </p>
        )}
        {progress.outOfScope > 0 && (
          <p className="muted tl-session-note">
            {progress.outOfScope} of its results fall outside its scope, app, build or network.
          </p>
        )}
      </Panel>
    );
  }

  return null;
}

function Fact({
  label,
  value,
  title,
  mono,
}: {
  label: string;
  value: string;
  title?: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? 'mono' : undefined} title={title}>
        {value || '—'}
      </dd>
    </div>
  );
}

interface PanelProps {
  title: string;
  subtitle: string;
  /** Newest first. */
  results: TestRun[];
  sessionsById: Map<string, TestSession>;
  titles: Map<string, Map<string, string>>;
  repeats: ReadonlySet<string>;
  identityOf: (ownerId: string) => string;
  onOpenTest: (app: string, testId: string) => void;
  onClose: () => void;
  children?: ReactNode;
}

function Panel({
  title,
  subtitle,
  results,
  sessionsById,
  titles,
  repeats,
  identityOf,
  onOpenTest,
  onClose,
  children,
}: PanelProps) {
  const [only, setOnly] = useState<TimelineResult | null>(null);
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [only]);

  const counts = useMemo(() => {
    const out = emptyCounts();
    for (const run of results) out[timelineResult(run, repeats)] += 1;
    return out;
  }, [results, repeats]);
  // A result kind that a refresh emptied no longer filters anything.
  const filter = only && counts[only] > 0 ? only : null;
  const matching = filter ? results.filter((r) => timelineResult(r, repeats) === filter) : results;

  return (
    <section className="tl-detail" aria-label={`${title}, ${subtitle}`}>
      <div className="tl-detail-head">
        <div>
          <h3 className="tl-detail-title">{title}</h3>
          <p className="tl-detail-sub muted">{subtitle}</p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>

      {children}

      <div className="tl-detail-filter" role="group" aria-label="Show results">
        <button
          type="button"
          className="tl-range"
          aria-pressed={filter === null}
          onClick={() => setOnly(null)}
        >
          All {results.length.toLocaleString()}
        </button>
        {STACK.filter((r) => counts[r] > 0).map((r) => (
          <button
            key={r}
            type="button"
            className="tl-range"
            aria-pressed={filter === r}
            onClick={() => setOnly(filter === r ? null : r)}
          >
            <span className={`tl-key tl-seg-${r}`} />
            {TIMELINE_LABEL[r]} {counts[r].toLocaleString()}
          </button>
        ))}
      </div>

      {results.length === 0 ? (
        <p className="muted">No results were recorded here.</p>
      ) : (
        <ul className="run-history">
          {matching.slice(0, shown).map((run) => {
            const app = run.app ?? '';
            const tests = titles.get(app);
            const known = tests?.has(run.testId);
            return (
              <RunItem
                key={run.documentId}
                run={run}
                label={TIMELINE_LABEL[timelineResult(run, repeats)]}
                // Results as they were recorded, whatever release is under test now.
                release={NO_RELEASE}
                identityOf={identityOf}
                sessions={sessionsById}
                tests={tests}
                onOpenTest={(testId) => onOpenTest(app, testId)}
                heading={
                  <>
                    {known ? (
                      <button
                        type="button"
                        className="test-ref"
                        title="Open this test and its history"
                        onClick={() => onOpenTest(app, run.testId)}
                      >
                        {run.testId}
                      </button>
                    ) : (
                      <code title="Not in the test catalog">{run.testId}</code>
                    )}
                    {known && (
                      <span className="run-item-title">
                        <InlineText text={tests!.get(run.testId)!} plain />
                      </span>
                    )}
                  </>
                }
              />
            );
          })}
        </ul>
      )}
      {matching.length > shown && (
        <button
          type="button"
          className="link-button tl-more"
          onClick={() => setShown(matching.length)}
        >
          Show all {matching.length.toLocaleString()}
        </button>
      )}
    </section>
  );
}
