// Paging rules for document queries that must be complete.

import type { RawDocument } from './normalize';

export const PAGE_LIMIT = 100; // Platform caps document queries at 100 per request.

export interface Page {
  /** Every row of the page in query order, including ones without a document. */
  entries: Array<[string, RawDocument | undefined]>;
  /** Block height and time of the proof this page was read from. */
  height: bigint | undefined;
  timeMs: number;
}

export type PageFetcher = (startAfter?: string) => Promise<Page>;

export interface Scan {
  documents: Array<[string, RawDocument]>;
  /** Earliest block time among the pages read; undefined when none was. */
  provenAt: number | undefined;
  /** Block height of the last page read. */
  height: bigint | undefined;
  /** True only when every page succeeded. */
  complete: boolean;
  error?: Error;
}

export interface ScanOptions {
  signal?: AbortSignal;
}

/**
 * Read every page. A page that fails or cannot be trusted ends the scan, which
 * keeps the pages before it and is marked incomplete. There is no limit on the
 * number of documents.
 */
export async function scanPages(fetchPage: PageFetcher, options: ScanOptions = {}): Promise<Scan> {
  return scan(fetchPage, false, options.signal);
}

/** Read every page, or fail: partial data is an error here. */
export async function scanAll(fetchPage: PageFetcher, options: ScanOptions = {}): Promise<Scan> {
  const result = await scan(fetchPage, false, options.signal);
  if (result.error) throw result.error;
  return result;
}

/**
 * Read every page at one proof height. For documents that move within their
 * index while we page (a renewed session), which can hide a row. Starts again
 * from the first page when the height changes or a page fails.
 */
export async function scanAtOneHeight(
  fetchPage: PageFetcher,
  options: ScanOptions & { attempts?: number } = {},
): Promise<Scan> {
  let failure = new Error('No complete read at one block height');
  for (let attempt = 0; attempt < (options.attempts ?? 5); attempt++) {
    const result = await scan(fetchPage, true, options.signal);
    if (result.complete) return result;
    if (result.error) failure = result.error;
  }
  throw failure;
}

/** Why a page cannot be taken at its word, if it cannot. */
function flaw(page: Page, oneHeight: boolean): string | undefined {
  if (!Number.isFinite(page.timeMs)) return 'Proof without a block time';
  if (oneHeight && page.height === undefined) return 'Proof without a block height';
  if (page.entries.some(([, doc]) => !doc)) return 'Page with a missing document';
  return undefined;
}

/** An aborted scan rejects: it has no result, partial or otherwise. */
async function scan(
  fetchPage: PageFetcher,
  oneHeight: boolean,
  signal: AbortSignal | undefined,
): Promise<Scan> {
  const documents: Array<[string, RawDocument]> = [];
  let provenAt: number | undefined;
  let height: bigint | undefined;
  let startAfter: string | undefined;
  const cursors = new Set<string>();
  const failed = (error: Error): Scan => ({ documents, provenAt, height, complete: false, error });

  for (;;) {
    let page: Page;
    try {
      signal?.throwIfAborted();
      page = await fetchPage(startAfter);
    } catch (err) {
      signal?.throwIfAborted();
      return failed(err instanceof Error ? err : new Error(String(err)));
    }
    const wrong = flaw(page, oneHeight);
    if (wrong) return failed(new Error(wrong));
    if (oneHeight && height !== undefined && page.height !== height) {
      return { documents, provenAt, height, complete: false };
    }

    const full = page.entries.length >= PAGE_LIMIT;
    const next = full ? page.entries[page.entries.length - 1][0] : undefined;
    // A cursor seen before would read the same pages for ever.
    if (next !== undefined && cursors.has(next)) return failed(new Error('Cursor did not advance'));

    height = page.height;
    provenAt = provenAt === undefined ? page.timeMs : Math.min(provenAt, page.timeMs);
    for (const [id, doc] of page.entries) documents.push([id, doc!]);
    if (next === undefined) return { documents, provenAt, height, complete: true };
    cursors.add(next);
    startAfter = next;
  }
}
