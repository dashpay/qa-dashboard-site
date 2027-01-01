import type { DisplayResult, ImplStatus } from '../sdk/types';
import { IMPL_STATUS_LABEL, RESULT_LABEL } from '../sdk/types';

export function ResultBadge({
  result,
  otherRelease,
  label = RESULT_LABEL[result === 'pass-other' ? 'pass' : result],
}: {
  result: DisplayResult;
  /** Release of the run, when it is not the one under test. */
  otherRelease?: string;
  label?: string;
}) {
  const text = otherRelease ? `${label} (${otherRelease})` : label;
  return (
    <span className={`badge result result-${result}`} title={text}>
      {text}
    </span>
  );
}

export function ImplBadge({ status }: { status: ImplStatus }) {
  return (
    <span className={`badge impl impl-${status}`} title={IMPL_STATUS_LABEL[status]}>
      {IMPL_STATUS_LABEL[status]}
    </span>
  );
}

/** Render a test's cross-cutting tags as small chips. */
export function TagChips({ tags }: { tags: string[] }) {
  if (tags.length === 0) return <span className="muted">—</span>;
  return (
    <span className="tag-chips">
      {tags.map((t) => (
        <span key={t} className="badge tag" title={t}>
          {t}
        </span>
      ))}
    </span>
  );
}
