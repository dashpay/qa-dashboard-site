// Paging rules for document queries that must be complete.

import type { RawDocument } from './normalize';

export const PAGE_LIMIT = 100; // Platform caps document queries at 100 per request.

export interface Page {
  /** Every row of the page in query order, including ones without a document. */
  entries: Array<[string, RawDocument | undefined]>;
  /** Block height and time of the proof this page was read from. */
  height: bigint;
  timeMs: number;
}

export type PageFetcher = (startAfter?: string) => Promise<Page>;

export interface Scan {
  documents: Array<[string, RawDocument]>;
  /** Earliest block time among the pages read; undefined when none was. */
  provenAt: number | undefined;
  /** True only when every page succeeded. */
  complete: boolean;
  error?: Error;
}

/**
 * Read every page. A failed page ends the scan and keeps what arrived, marked
 * incomplete. There is no limit on the number of documents.
 */
export async function scanPages(fetchPage: PageFetcher): Promise<Scan> {
  return scan(fetchPage, false);
}

/** Read every page, or fail: partial data is an error here. */
export async function scanAll(fetchPage: PageFetcher): Promise<Scan> {
  const result = await scan(fetchPage, false);
  if (result.error) throw result.error;
  return result;
}

/**
 * Read every page at one proof height. For documents that move within their
 * index while we page (a renewed session), which can hide a row. Starts again
 * from the first page when the height changes or a page fails.
 */
export async function scanAtOneHeight(fetchPage: PageFetcher, attempts = 5): Promise<Scan> {
  let failure = new Error('No complete read at one block height');
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await scan(fetchPage, true);
    if (result.complete) return result;
    if (result.error) failure = result.error;
  }
  throw failure;
}

async function scan(fetchPage: PageFetcher, oneHeight: boolean): Promise<Scan> {
  const documents: Array<[string, RawDocument]> = [];
  let provenAt: number | undefined;
  let height: bigint | undefined;
  let startAfter: string | undefined;

  for (;;) {
    let page: Page;
    try {
      page = await fetchPage(startAfter);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      return { documents, provenAt, complete: false, error };
    }
    if (oneHeight && height !== undefined && page.height !== height) {
      return { documents, provenAt, complete: false };
    }
    height = page.height;
    provenAt = provenAt === undefined ? page.timeMs : Math.min(provenAt, page.timeMs);
    for (const [id, doc] of page.entries) {
      if (doc) documents.push([id, doc]);
    }
    if (page.entries.length < PAGE_LIMIT) return { documents, provenAt, complete: true };
    startAfter = page.entries[page.entries.length - 1][0];
  }
}
