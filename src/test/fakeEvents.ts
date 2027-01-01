// A stand-in for the SDK's event subscriptions: each open is recorded, and a
// test sends it events, ends it or fails it.

import type { QaEvent, QaEvents } from '../sdk/events';

export class FakeEvents implements QaEvents {
  closed = false;
  private readonly waiting: QaEvent[] = [];
  private ended = false;
  private error: unknown;
  private wake: () => void = () => {};

  constructor(
    readonly from: bigint | undefined,
    readonly sessions: boolean,
  ) {}

  send(...events: QaEvent[]) {
    this.waiting.push(...events);
    this.wake();
  }
  checkpoint(height: number) {
    this.send({ type: 'checkpoint', blockHeight: BigInt(height) });
  }
  match(blockTimeMs: number, ...matchedFilters: number[]) {
    this.send({ type: 'stateTransition', blockTimeMs: BigInt(blockTimeMs), matchedFilters });
  }
  end(error?: unknown) {
    this.ended = true;
    this.error = error;
    this.wake();
  }
  close() {
    this.closed = true;
    this.end();
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.waiting.length > 0 && !this.closed) yield this.waiting.shift()!;
      if (this.ended) {
        if (this.error !== undefined) throw this.error;
        return;
      }
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

/** Opens streams. `refuse` is thrown by the first read, as the SDK does. */
export function createFakeStreams() {
  const streams = {
    opened: [] as FakeEvents[],
    refuse: undefined as unknown,
    last: () => streams.opened[streams.opened.length - 1],
    open: async (sessions: boolean, from: bigint | undefined): Promise<QaEvents> => {
      const events = new FakeEvents(from, sessions);
      streams.opened.push(events);
      if (streams.refuse !== undefined) events.end(streams.refuse);
      return events;
    },
  };
  return streams;
}

/** What the SDK throws on a network below protocol version 16. */
export const TOO_OLD = {
  name: 'ProtocolVersionNotActive',
  message: 'subscribe_to_events needs Platform protocol version 16',
  isRetriable: false,
};
