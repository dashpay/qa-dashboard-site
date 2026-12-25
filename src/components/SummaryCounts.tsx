import type { Summary } from '../data/compute';
import { DISPLAY_RESULTS, resultGroupLabel } from '../sdk/types';
import { formatRelative } from '../format';

interface Props {
  summary: Summary;
  currentFamily: string | null;
}

export function SummaryCounts({ summary, currentFamily }: Props) {
  return (
    <section className="summary" aria-label="Summary">
      <div className="summary-grid">
        <Stat label="Test cases" value={summary.totalCases} />
        <Stat label="Runs" value={summary.totalRuns} />
        <Stat label="Builds" value={summary.distinctBuilds} />
        <Stat label="Networks" value={summary.distinctNetworks} />
        <Stat label="Last run" value={formatRelative(summary.lastRunAt)} />
      </div>
      <div className="result-tally" role="list" aria-label="Latest result breakdown">
        {DISPLAY_RESULTS.map((r) => (
          <div key={r} role="listitem" className={`tally tally-${r}`}>
            <span className="tally-count">{summary.resultCounts[r]}</span>
            <span className="tally-label">{resultGroupLabel(r, currentFamily)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="stat" title={hint}>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  );
}
