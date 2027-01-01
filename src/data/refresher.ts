// Keeps a loaded store current: the event stream says when to read, and the
// poller makes the reads. Without a stream the poller works as it always did.

import { ADMIN_FILTER, type QaEvents } from '../sdk/events';
import { createPoller } from './poller';
import { readThrough, type QaStore } from './qaStore';
import { createStream, type Stream, type StreamState } from './stream';

export interface RefresherOptions {
  store: QaStore;
  /** Absent when there is no network to follow (the demo). */
  openEvents?: (
    sessions: boolean,
    from: bigint | undefined,
    signal: AbortSignal,
  ) => Promise<QaEvents>;
  isVisible: () => boolean;
  onStream?: (state: StreamState) => void;
}

export interface Refresher {
  /** Turn automatic refreshing on or off. */
  setEnabled: (enabled: boolean) => void;
  /** Call whenever the page is shown or hidden. */
  visibilityChanged: () => void;
  dispose: () => void;
}

export function createRefresher({
  store,
  openEvents,
  isVisible,
  onStream,
}: RefresherOptions): Refresher {
  const poller = createPoller({
    poll: (cancelled) => store.poll(cancelled),
    isVisible,
    readThrough: () => readThrough(store.getState()),
  });
  let enabled = false;
  let stream: Stream | undefined;
  /** Whether the open stream follows sessions. */
  let sessions: boolean | null = null;

  // What to follow is known once the contract has been read, and changes when
  // the contract gains sessions.
  function follow() {
    const { sessionsSupported } = store.getState();
    if (!openEvents || sessionsSupported === null || sessionsSupported === sessions) return;
    sessions = sessionsSupported;
    stream?.dispose();
    stream = createStream({
      open: (from, signal) => openEvents(sessionsSupported, from, signal),
      onMatch({ blockTimeMs, matchedFilters }) {
        if (matchedFilters.includes(ADMIN_FILTER)) store.adminsChanged();
        poller.readSoon(Number(blockTimeMs));
      },
      onState(state) {
        poller.setLive(state.mode === 'live');
        onStream?.(state);
      },
      isVisible,
    });
    stream.setEnabled(enabled);
  }
  const unsubscribe = store.subscribe(follow);
  follow();

  return {
    setEnabled(next) {
      enabled = next;
      poller.setEnabled(next);
      stream?.setEnabled(next);
    },
    visibilityChanged() {
      poller.visibilityChanged();
      stream?.visibilityChanged();
    },
    dispose() {
      unsubscribe();
      poller.dispose();
      stream?.dispose();
    },
  };
}
