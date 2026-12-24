import { describe, expect, it } from 'vitest';
import { scanAll, scanAtOneHeight, scanPages, type Page } from './scan';

/** Serve `total` rows in pages of 100; `tweak` may change or fail a request. */
function pages(total: number, tweak?: (call: number, page: Page) => Page | Error) {
  const calls: Array<string | undefined> = [];
  const fetch = async (startAfter?: string): Promise<Page> => {
    calls.push(startAfter);
    const from = startAfter ? Number(startAfter.slice(1)) + 1 : 0;
    const entries: Page['entries'] = [];
    for (let i = from; i < Math.min(from + 100, total); i++) entries.push([`d${i}`, { properties: {} }]);
    const page: Page = { entries, height: 7n, timeMs: 1_000 + calls.length };
    const out = tweak ? tweak(calls.length, page) : page;
    if (out instanceof Error) throw out;
    return out;
  };
  return { fetch, calls };
}

describe('scanPages', () => {
  it('pages to the end with no limit on the number of documents', async () => {
    const { fetch, calls } = pages(20_001);
    const scan = await scanPages(fetch);
    expect(scan.documents).toHaveLength(20_001);
    expect(scan.complete).toBe(true);
    expect(calls).toHaveLength(201);
  });

  it('reports the earliest block time among its own pages', async () => {
    const { fetch } = pages(250, (call, page) => ({ ...page, timeMs: call === 2 ? 5 : 50 }));
    expect((await scanPages(fetch)).provenAt).toBe(5);
  });

  it('keeps what arrived and is not complete when the last page fails', async () => {
    const { fetch } = pages(250, (call, page) => (call === 3 ? new Error('boom') : page));
    const scan = await scanPages(fetch);
    expect(scan.documents).toHaveLength(200);
    expect(scan.complete).toBe(false);
    expect(scan.error?.message).toBe('boom');
  });

  it('rejects a page with a missing document, keeping the pages before it', async () => {
    const { fetch } = pages(250, (call, page) =>
      call === 2 ? { ...page, entries: page.entries.map((e, i) => (i === 7 ? [e[0], undefined] : e)) } : page,
    );
    const scan = await scanPages(fetch);
    expect(scan.complete).toBe(false);
    expect(scan.documents).toHaveLength(100);
    expect(scan.error?.message).toMatch(/missing document/i);
  });

  it('does not take a one-row page without its document for an empty result', async () => {
    const scan = await scanPages(async () => ({ entries: [['S', undefined]], height: 1n, timeMs: 5 }));
    expect(scan.complete).toBe(false);
    expect(scan.provenAt).toBeUndefined();
  });

  it('stops when the cursor does not advance, keeping each document once', async () => {
    const first = await pages(100).fetch();
    let calls = 0;
    const scan = await scanPages(async () => {
      if (++calls > 4) throw new Error('kept fetching');
      return first;
    });
    expect(calls).toBe(2);
    expect(scan.complete).toBe(false);
    expect(scan.documents).toHaveLength(100);
    expect(scan.error?.message).toMatch(/cursor/i);
  });

  it('stops when the cursor returns to an earlier one', async () => {
    const source = pages(200);
    const [a, b] = [await source.fetch(), await source.fetch('d99')];
    let calls = 0;
    const scan = await scanPages(async () => {
      if (++calls > 6) throw new Error('kept fetching');
      return calls % 2 === 1 ? a : b;
    });
    expect(calls).toBe(3);
    expect(scan.documents).toHaveLength(200);
    expect(scan.error?.message).toMatch(/cursor/i);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects a page whose proof time is %s',
    async (timeMs) => {
      const { fetch } = pages(250, (call, page) => (call === 2 ? { ...page, timeMs } : page));
      const scan = await scanPages(fetch);
      expect(scan.complete).toBe(false);
      expect(scan.documents).toHaveLength(100);
      expect(Number.isFinite(scan.provenAt)).toBe(true);
    },
  );
});

describe('cancelled scans', () => {
  it.each([
    ['scanPages', scanPages],
    ['scanAtOneHeight', scanAtOneHeight],
  ])('%s asks for no further page once aborted', async (_name, scan) => {
    const controller = new AbortController();
    const source = pages(350);
    const fetch = async (startAfter?: string) => {
      const page = await source.fetch(startAfter);
      controller.abort();
      return page;
    };
    await expect(scan(fetch, { signal: controller.signal })).rejects.toThrow(/abort/i);
    expect(source.calls).toHaveLength(1);
  });
});

describe('scanAll', () => {
  it('throws instead of returning partial data', async () => {
    const { fetch } = pages(250, (call, page) => (call === 3 ? new Error('boom') : page));
    await expect(scanAll(fetch)).rejects.toThrow('boom');
  });
});

describe('scanAtOneHeight', () => {
  it('reads more than 100 documents at one height', async () => {
    const { fetch } = pages(230);
    expect((await scanAtOneHeight(fetch)).documents).toHaveLength(230);
  });

  it('starts again from page 1 when the height changes between pages', async () => {
    const { fetch, calls } = pages(150, (call, page) => (call === 2 ? { ...page, height: 8n } : page));
    const scan = await scanAtOneHeight(fetch);
    expect(scan.documents).toHaveLength(150);
    expect(calls).toEqual([undefined, 'd99', undefined, 'd99']);
  });

  it('starts again when the cursor is gone', async () => {
    const { fetch, calls } = pages(150, (call, page) =>
      call === 2 ? new Error('startAfter document not found') : page,
    );
    expect((await scanAtOneHeight(fetch)).documents).toHaveLength(150);
    expect(calls).toHaveLength(4);
  });

  it('rejects a mutable read without a proof height, within five attempts', async () => {
    const { fetch, calls } = pages(50, (_call, page) => ({ ...page, height: undefined as never }));
    await expect(scanAtOneHeight(fetch)).rejects.toThrow(/height/i);
    expect(calls).toHaveLength(5);
  });

  it('restarts a mutable read after a page with a missing document', async () => {
    const { fetch, calls } = pages(150, (call, page) =>
      call === 2 ? { ...page, entries: [['x', undefined]] } : page,
    );
    expect((await scanAtOneHeight(fetch)).documents).toHaveLength(150);
    expect(calls).toHaveLength(4);
  });

  it('reports the height the read was made at', async () => {
    expect((await scanAtOneHeight(pages(150).fetch)).height).toBe(7n);
  });

  it('gives up after 5 tries', async () => {
    const { fetch, calls } = pages(150, (call, page) => ({ ...page, height: BigInt(call) }));
    await expect(scanAtOneHeight(fetch)).rejects.toThrow();
    expect(calls).toHaveLength(10);
  });
});
