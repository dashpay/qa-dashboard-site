import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeStreams, TOO_OLD } from '../test/fakeEvents';
import {
  createStream,
  INTERRUPTED_GRACE_MS,
  OPEN_DEADLINE_MS,
  REOPEN_MS,
  UNSUPPORTED_RETRY_MS,
  type Stream,
  type StreamState,
} from './stream';

let streams = createFakeStreams();
let visible = true;
let stream: Stream;
let states: StreamState[] = [];
const onMatch = vi.fn();
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const modes = () => states.map((s) => s.mode);
const froms = () => streams.opened.map((s) => s.from);

beforeEach(async () => {
  vi.useFakeTimers();
  streams = createFakeStreams();
  visible = true;
  states = [];
  onMatch.mockClear();
  stream = createStream({
    open: (from) => streams.open(true, from),
    onMatch,
    onState: (state) => states.push(state),
    isVisible: () => visible,
  });
});
afterEach(() => {
  stream.dispose();
  vi.useRealTimers();
});

async function start() {
  stream.setEnabled(true);
  await tick();
}

describe('createStream', () => {
  it('is live from the first checkpoint and passes matches on', async () => {
    await start();
    expect(modes()).toEqual(['connecting']);
    streams.last().checkpoint(10);
    streams.last().match(5_000, 0);
    await tick();
    expect(modes()).toEqual(['connecting', 'live']);
    expect(onMatch).toHaveBeenCalledWith(
      expect.objectContaining({ blockTimeMs: 5_000n, matchedFilters: [0] }),
    );
  });

  it('opens again from the block after the last checkpoint', async () => {
    await start();
    streams.last().checkpoint(10);
    streams.last().checkpoint(12);
    await tick();
    streams.last().end(new Error('gone'));
    await tick();
    expect(states.at(-1)).toEqual({ mode: 'failed', reason: 'gone' });
    await tick(REOPEN_MS[0] - 1);
    expect(streams.opened).toHaveLength(1);
    await tick(1);
    expect(froms()).toEqual([undefined, 13n]);
  });

  it('starts from the current block when the old one is refused', async () => {
    await start();
    streams.last().checkpoint(10);
    await tick();
    streams.refuse = new Error('pruned');
    streams.last().end();
    await tick(REOPEN_MS[0]);
    await tick();
    // The refused height, then at once the current block, then no hurry.
    expect(froms()).toEqual([undefined, 11n, undefined]);
    await tick(REOPEN_MS[1] - 1);
    expect(streams.opened).toHaveLength(3);
  });

  it('starts from the current block when the old one cannot be verified', async () => {
    await start();
    streams.last().checkpoint(10);
    await tick();
    visible = false;
    stream.visibilityChanged();
    visible = true;
    stream.visibilityChanged();
    await tick();
    // The opening checkpoint comes unproved; the key of the block is gone.
    streams.last().checkpoint(10);
    streams.last().send({ type: 'interrupted' });
    await tick(1);
    expect(froms()).toEqual([undefined, 11n, undefined]);
    expect(streams.opened[1].closed).toBe(true);
  });

  it('leaves a short interruption to the SDK', async () => {
    await start();
    streams.last().checkpoint(10);
    streams.last().send({ type: 'interrupted' });
    await tick(INTERRUPTED_GRACE_MS - 1);
    expect(modes()).toEqual(['connecting', 'live', 'interrupted']);
    streams.last().send({ type: 'resumed' });
    await tick(INTERRUPTED_GRACE_MS);
    expect(modes()).toEqual(['connecting', 'live', 'interrupted', 'live']);
    expect(streams.opened).toHaveLength(1);
  });

  it('starts afresh after a long interruption', async () => {
    await start();
    streams.last().checkpoint(10);
    streams.last().send({ type: 'interrupted' });
    await tick(INTERRUPTED_GRACE_MS);
    await tick();
    expect(froms()).toEqual([undefined, undefined]);
  });

  it('asks a network without the stream only now and then', async () => {
    streams.refuse = TOO_OLD;
    await start();
    expect(modes()).toEqual(['connecting', 'unsupported']);
    await tick(UNSUPPORTED_RETRY_MS - 1);
    expect(streams.opened).toHaveLength(1);
    streams.refuse = undefined;
    await tick(1);
    streams.last().checkpoint(1);
    await tick();
    expect(states.at(-1)).toEqual({ mode: 'live' });
  });

  it('waits longer after each failure in a row', async () => {
    streams.refuse = { name: 'DapiClientError', message: 'no node' };
    await start();
    let opened = 1;
    for (const wait of [...REOPEN_MS, REOPEN_MS[REOPEN_MS.length - 1]]) {
      await tick(wait - 1);
      expect(streams.opened).toHaveLength(opened);
      await tick(1);
      expect(streams.opened).toHaveLength(++opened);
    }
  });

  it('gives up a stream that never begins', async () => {
    await start();
    await tick(OPEN_DEADLINE_MS);
    expect(states.at(-1)).toEqual({ mode: 'failed', reason: 'No answer' });
    expect(streams.last().closed).toBe(true);
  });

  it.each([
    ['hiding the page', () => ((visible = false), stream.visibilityChanged())],
    ['switching off', () => stream.setEnabled(false)],
    ['disposal', () => stream.dispose()],
  ])('ends on %s, for good', async (_name, stop) => {
    await start();
    streams.last().checkpoint(10);
    await tick();
    stop();
    streams.last().match(1, 0);
    await tick(UNSUPPORTED_RETRY_MS);
    expect(streams.last().closed).toBe(true);
    expect(streams.opened).toHaveLength(1);
    expect(onMatch).not.toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ mode: 'off' });
  });
});
