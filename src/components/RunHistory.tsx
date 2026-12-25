import type { TestCaseView } from '../data/compute';
import { ImplBadge, ResultBadge } from './badges';
import { Evidence } from './EvidenceLink';
import { formatTimestamp, truncateMiddle } from '../format';
import type { Claim } from '../data/sessions';
import type { TestSession } from '../sdk/types';
import { CLAIM_LABEL, describeClaim } from './claims';
import { Elapsed } from './Elapsed';
import { Description, InlineText } from './Prose';
import { displayResult, otherRelease, type Release } from '../data/release';

interface Props {
  view: TestCaseView | null;
  release: Release;
  identityOf: (ownerId: string) => string;
  /** Live claims on this test. */
  claims: Claim[];
  /** Loaded sessions by document id, to name the agent behind a run. */
  sessions: Map<string, TestSession>;
  /** Titles of the shown app's tests by id, for references between tests. */
  tests: ReadonlyMap<string, string>;
  onOpenTest: (testId: string) => void;
  onClose: () => void;
}

/** Drill-in panel: the full run history for one test case. */
export function RunHistory({
  view,
  release,
  identityOf,
  claims,
  sessions,
  tests,
  onOpenTest,
  onClose,
}: Props) {
  if (!view) return null;
  const tc = view.testCase;
  const references = { tests, self: tc.testId, onOpenTest };

  return (
    <aside className="drawer" role="dialog" aria-label={`Run history for ${tc.testId}`}>
      <div className="drawer-header">
        <div>
          <h2 className="drawer-title">
            {tc.testId}{' '}
            <ResultBadge result={view.latestResult} otherRelease={view.latestOtherRelease} />
          </h2>
          <p className="drawer-subtitle">
            <InlineText text={tc.title} {...references} />
          </p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>

      {claims.map((claim) => (
        <p
          key={claim.session.documentId}
          className={`claim-line claim-${claim.kind}`}
          title={describeClaim(claim, identityOf(claim.session.ownerId))}
        >
          <strong>
            {CLAIM_LABEL[claim.kind]} by {claim.session.agent}
          </strong>
          <span>
            {identityOf(claim.session.ownerId)} · {claim.session.buildRef} · {claim.session.network}
            {claim.session.startedAt !== undefined && (
              <>
                {' · '}
                <Elapsed since={claim.session.startedAt} />
              </>
            )}
          </span>
        </p>
      ))}

      <dl className="meta-grid">
        <div>
          <dt>Tier</dt>
          <dd>{tc.tier ?? '—'}</dd>
        </div>
        <div>
          <dt>Layer</dt>
          <dd>{tc.layer ?? '—'}</dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{tc.category ?? '—'}</dd>
        </div>
        <div>
          <dt>Impl</dt>
          <dd>
            <ImplBadge status={tc.implStatus} />
          </dd>
        </div>
        {tc.app && (
          <div>
            <dt>App</dt>
            <dd>{tc.app}</dd>
          </div>
        )}
      </dl>

      {tc.description && <Description text={tc.description} {...references} />}
      {tc.prerequisites && (
        <div className="prose">
          <h4 className="prose-heading">Prerequisites</h4>
          <p className="prose-line">
            <InlineText text={tc.prerequisites} {...references} />
          </p>
        </div>
      )}
      {(tc.planCommit || tc.entryPoint) && (
        <p className="drawer-source muted">
          {tc.planCommit && (
            <span>
              Plan commit <code className="mono">{tc.planCommit}</code>
            </span>
          )}
          {tc.entryPoint && (
            <span>
              Entry point <code className="mono">{tc.entryPoint}</code>
            </span>
          )}
        </p>
      )}

      <h3 className="drawer-section">Run history ({view.history.length})</h3>
      {view.history.length === 0 ? (
        <p className="muted">No runs recorded for this test.</p>
      ) : (
        <ul className="run-history">
          {view.history.map((run) => {
            const session = run.sessionId ? sessions.get(run.sessionId) : undefined;
            // Only the session's owner can record under it.
            const agent = session?.ownerId === run.ownerId ? session?.agent : undefined;
            return (
              <li key={run.documentId} className="run-item">
                <div className="run-item-head">
                  <ResultBadge
                    result={displayResult(run, release)}
                    otherRelease={otherRelease(run, release)}
                  />
                  <span className="run-when" title={formatTimestamp(run.executedAt)}>
                    {formatTimestamp(run.executedAt)}
                  </span>
                </div>
                <div className="run-item-meta">
                  {run.network && <span className="chip">{run.network}</span>}
                  {run.buildRef && (
                    <span className="chip mono" title={run.buildRef}>
                      {truncateMiddle(run.buildRef, 12, 8)}
                    </span>
                  )}
                  {run.app && <span className="chip subtle">{run.app}</span>}
                  {agent && <span className="chip">agent {agent}</span>}
                  {run.ownerId && (
                    <span className="chip subtle" title={run.ownerId}>
                      by {identityOf(run.ownerId)}
                    </span>
                  )}
                  {run.device && <span className="chip subtle">{run.device}</span>}
                  <Evidence run={run} />
                </div>
                {run.blockerReason && (
                  <p className="run-notes">
                    <strong>Blocked:</strong> <InlineText text={run.blockerReason} {...references} />
                  </p>
                )}
                {run.notes && (
                  <p className="run-notes">
                    <InlineText text={run.notes} {...references} />
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
