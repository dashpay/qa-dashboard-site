import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StreamState } from '../data/stream';
import { RefreshMode } from './RefreshMode';

const text = (stream: StreamState) =>
  renderToStaticMarkup(<RefreshMode stream={stream} />).replace(/<[^>]*>/g, '');

describe('RefreshMode', () => {
  it.each<[StreamState, string]>([
    [{ mode: 'live' }, 'Live'],
    [{ mode: 'connecting' }, 'Every 30 s'],
    [{ mode: 'unsupported' }, 'Every 30 s, no live stream on this network yet'],
    [{ mode: 'interrupted' }, 'Every 30 s, live stream interrupted'],
    [{ mode: 'failed', reason: 'x' }, 'Every 30 s, live stream unavailable'],
  ])('says how the page is kept current: %j', (stream, label) => {
    expect(text(stream)).toBe(label);
  });
});
