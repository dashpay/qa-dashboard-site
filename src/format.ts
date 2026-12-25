// Small presentation helpers.

export function formatTimestamp(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelative(ms: number | null | undefined): string {
  if (!ms) return 'never';
  const diff = Date.now() - ms;
  if (diff < 0) return 'just now';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

export function truncateMiddle(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** Name shown for an identity: DPNS name, else admin label, else a short id. */
export function identityName(
  ownerId: string | undefined,
  names: Map<string, string>,
  adminLabels: Map<string, string>,
): string {
  if (!ownerId) return '—';
  return names.get(ownerId) || adminLabels.get(ownerId) || `${ownerId.slice(0, 5)}…`;
}

/** A running duration to the second, never below zero. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`;
  if (m > 0) return `${m}m ${pad(s)}s`;
  return `${s}s`;
}

/** A stretch of time in local terms, as short as it can be said. */
export function formatSpan(start: number, end: number, locale?: string): string {
  const day = (ms: number) =>
    new Date(ms).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  const time = (ms: number) =>
    new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const midnight = (ms: number) => {
    const d = new Date(ms);
    return d.getHours() === 0 && d.getMinutes() === 0;
  };
  // Whole days: name the last day rather than the midnight after it.
  if (midnight(start) && midnight(end)) {
    const last = day(end - 1);
    return day(start) === last ? last : `${day(start)} to ${last}`;
  }
  if (day(start) === day(end - 1)) return `${day(start)}, ${time(start)} to ${time(end)}`;
  return `${day(start)}, ${time(start)} to ${day(end)}, ${time(end)}`;
}
