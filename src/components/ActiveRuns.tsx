import { sessionExpiresAt, type SessionProgress, type SessionState } from '../data/sessions';
import { scopeLabel } from '../data/sessions';
import type { TestSession } from '../sdk/types';
import { truncateMiddle } from '../format';
import { Elapsed } from './Elapsed';

export interface ActiveRun {
  session: TestSession;
  state: SessionState;
  /** Null while the session's runs are not fully loaded. */
  progress: SessionProgress | null;
  identity: string;
}

interface Props {
  runs: ActiveRun[];
  /** Block time the leases are judged by; undefined before the first read. */
  now: number | undefined;
  chainStale: boolean;
  onSelectApp: (app: string) => void;
}

/** Who is testing right now, across all apps. */
export function ActiveRuns({ runs, now, chainStale, onSelectApp }: Props) {
  return (
    <section className="active-runs" aria-labelledby="active-runs-title">
      <h2 className="section-title" id="active-runs-title">
        Active runs
      </h2>
      {chainStale && (
        <p className="stale-note" role="status">
          Chain data is stale: the latest block is over 10 minutes old.
        </p>
      )}
      {now === undefined ? (
        <p className="active-empty muted">Active runs are not loaded yet.</p>
      ) : runs.length === 0 ? (
        <p className="active-empty muted">Nobody is testing right now.</p>
      ) : (
        <ul className="active-list">
          {runs.map((run) => (
            <li key={run.session.documentId}>
              <ActiveRunRow run={run} now={now} onSelectApp={onSelectApp} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ActiveRunRow({
  run,
  now,
  onSelectApp,
}: {
  run: ActiveRun;
  now: number;
  onSelectApp: (app: string) => void;
}) {
  const { session, state, progress, identity } = run;
  // An unknown lease counts as held; only an expired one has let go.
  const expired = state === 'expired';
  const expiresAt = sessionExpiresAt(session);

  return (
    <button
      type="button"
      className={`active-run ${expired ? 'expired' : ''}`}
      title={`Show ${session.app}`}
      onClick={() => onSelectApp(session.app)}
    >
      <span className="active-head">
        <span className="active-who">
          <strong>{session.agent}</strong>
          <span className="muted">{identity}</span>
        </span>
        <span className="active-time">
          {session.startedAt !== undefined && <Elapsed since={session.startedAt} />}
          {expired ? (
            <span className="badge lease lapsed" title="The lease ran out without a renewal">
              Expired
            </span>
          ) : (
            <span className="badge lease">
              {state === 'unknown' || expiresAt === undefined
                ? 'Lease unknown'
                : `Expires in ${Math.max(1, Math.ceil((expiresAt - now) / 60_000))} min`}
            </span>
          )}
        </span>
      </span>

      <span className="active-meta">
        <span className="chip">{session.app}</span>
        <span className="chip mono" title={session.buildRef}>
          {truncateMiddle(session.buildRef, 12, 8)}
        </span>
        <span className="chip">{session.network}</span>
        <span className="chip">{scopeLabel(session)}</span>
      </span>

      {session.currentTestId && (
        <span className="active-current">
          {expired ? 'Last testing' : 'Testing'} <strong className="mono">{session.currentTestId}</strong>
        </span>
      )}

      {progress ? (
        <Progress progress={progress} />
      ) : (
        <span className="active-counts muted">Progress unavailable</span>
      )}
    </button>
  );
}

function Progress({ progress }: { progress: SessionProgress }) {
  const { planned, done, outOfScope } = progress;
  const percent = planned > 0 ? Math.min(100, (done / planned) * 100) : 0;
  return (
    <>
      <span
        className="progress"
        role="progressbar"
        aria-label="Tests done"
        aria-valuemin={0}
        aria-valuemax={Math.max(planned, done)}
        aria-valuenow={done}
      >
        <span className="progress-fill" style={{ width: `${percent}%` }} />
      </span>
      <span className="active-counts">
        <strong>
          {done} / {planned} done
        </strong>
        <span className="count-pass">{progress.pass} pass</span>
        <span className="count-fail">{progress.fail} fail</span>
        <span className="count-blocked">{progress.blocked} blocked</span>
        <span className="count-skipped">{progress.skipped} skipped</span>
        {outOfScope > 0 && <span className="muted">{outOfScope} out of scope</span>}
        {done > planned && (
          <span className="muted">more than planned: the catalog changed since the start</span>
        )}
      </span>
    </>
  );
}
