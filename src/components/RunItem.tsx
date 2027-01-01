import type { ReactNode } from 'react';
import { ResultBadge } from './badges';
import { Evidence } from './EvidenceLink';
import { InlineText } from './Prose';
import { formatTimestamp, truncateMiddle } from '../format';
import { displayResult, otherRelease, type Release } from '../data/release';
import type { TestRun, TestSession } from '../sdk/types';

/** Evidence up to this length fits a chip. */
const LONG_EVIDENCE = 28;

interface Props {
  run: TestRun;
  release: Release;
  identityOf: (ownerId: string) => string;
  /** Loaded sessions by document id, to name the agent behind a run. */
  sessions: Map<string, TestSession>;
  /** What to call the result, when not by its plain name. */
  label?: string;
  /** Shown before the result, to say which test the run is of. */
  heading?: ReactNode;
  /** Titles of tests by id, and what opens one, for references in the notes. */
  tests?: ReadonlyMap<string, string>;
  self?: string;
  onOpenTest?: (testId: string) => void;
}

/** One recorded result with everything stored about it. */
export function RunItem({ run, release, identityOf, sessions, label, heading, ...references }: Props) {
  const session = run.sessionId ? sessions.get(run.sessionId) : undefined;
  // Only the session's owner can record under it.
  const agent = session?.ownerId === run.ownerId ? session?.agent : undefined;
  // Evidence written as a sentence is read in full, not as a shortened chip.
  const evidence =
    run.evidenceText && run.evidenceText.length > LONG_EVIDENCE ? run.evidenceText : undefined;
  const chips = evidence ? { ...run, evidenceText: undefined } : run;
  return (
    <li className="run-item">
      {heading && <div className="run-item-test">{heading}</div>}
      <div className="run-item-head">
        <ResultBadge
          result={displayResult(run, release)}
          otherRelease={otherRelease(run, release)}
          label={label}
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
        {(!evidence || run.evidenceUrl || run.txid) && <Evidence run={chips} />}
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
      {evidence && (
        <p className="run-notes">
          <strong>Evidence:</strong> <InlineText text={evidence} {...references} />
        </p>
      )}
    </li>
  );
}
