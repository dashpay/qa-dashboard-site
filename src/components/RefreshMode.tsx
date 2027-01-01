import type { StreamState } from '../data/stream';

const POLLING = 'Every 30 s';

function describe(stream: StreamState): [label: string, title: string] {
  switch (stream.mode) {
    case 'live':
      return ['Live', 'New results are read as their block is committed, and every 2 minutes.'];
    case 'unsupported':
      return [
        `${POLLING}, no live stream on this network yet`,
        'The event stream needs Platform 5.2 (protocol version 16).',
      ];
    case 'interrupted':
      return [`${POLLING}, live stream interrupted`, 'Reconnecting to the event stream.'];
    case 'failed':
      return [`${POLLING}, live stream unavailable`, stream.reason];
    default:
      return [POLLING, 'Connecting to the event stream.'];
  }
}

/** How the page is kept current, and why when it is not by the live stream. */
export function RefreshMode({ stream }: { stream: StreamState }) {
  const [label, title] = describe(stream);
  return (
    <span className={stream.mode === 'live' ? 'refresh-mode live' : 'refresh-mode'} title={title}>
      {label}
    </span>
  );
}
