// An in-memory stand-in for the parts of the Evo SDK the dashboard reads.

import type { AppConfig } from '../config';

export const CONFIG: AppConfig = {
  network: 'testnet',
  contractId: 'contract',
  testCaseDocumentType: 'testCase',
  testRunDocumentType: 'testRun',
};

export interface FakeDoc {
  id: string;
  ownerId: { toString(): string };
  properties: Record<string, unknown>;
  createdAt: bigint;
  updatedAt: bigint;
}

export interface Query {
  dataContractId: string;
  documentTypeName: string;
  where?: Array<[string, string, unknown]>;
  orderBy?: Array<[string, 'asc' | 'desc']>;
  limit?: number;
  startAfter?: string;
}

export function fakeDoc(
  id: string,
  owner: string,
  properties: Record<string, unknown>,
  createdAt: number,
  updatedAt = createdAt,
): FakeDoc {
  return {
    id,
    ownerId: { toString: () => owner },
    properties,
    createdAt: BigInt(createdAt),
    updatedAt: BigInt(updatedAt),
  };
}

function field(doc: FakeDoc, name: string): unknown {
  if (name === '$ownerId') return String(doc.ownerId);
  if (name === '$createdAt') return Number(doc.createdAt);
  if (name === '$updatedAt') return Number(doc.updatedAt);
  return doc.properties[name];
}

function matches(doc: FakeDoc, [name, op, value]: [string, string, unknown]): boolean {
  const actual = field(doc, name);
  if (op === '==') return actual === value;
  if (op === '>') return (actual as number) > (value as number);
  if (op === '>=') return (actual as number) >= (value as number);
  throw new Error(`unsupported operator ${op}`);
}

export function createFakeChain(timeMs: number) {
  const chain = {
    timeMs,
    height: 100,
    hasSessions: true,
    docs: {
      testCase: [] as FakeDoc[],
      testRun: [] as FakeDoc[],
      testSession: [] as FakeDoc[],
      admin: [] as FakeDoc[],
      tier: [] as FakeDoc[],
      category: [] as FakeDoc[],
      app: [] as FakeDoc[],
    } as Record<string, FakeDoc[]>,
    queries: [] as Query[],
    /** Return an error to make this request fail. */
    fail: undefined as ((q: Query) => Error | undefined) | undefined,
    /** A node that is behind: sees nothing newer than the returned time. */
    lag: undefined as ((q: Query) => number | undefined) | undefined,
    /** Delay a response; it is computed when requested, delivered when released. */
    gate: undefined as ((q: Query) => Promise<void> | undefined) | undefined,
    sdk: undefined as unknown,
  };

  async function run(query: Query) {
    chain.queries.push(query);
    const error = chain.fail?.(query);
    if (error) throw error;
    if (query.documentTypeName === 'testSession' && !chain.hasSessions) {
      throw new Error('document type not found');
    }
    const view = chain.lag?.(query) ?? chain.timeMs;
    let rows = (chain.docs[query.documentTypeName] ?? []).filter(
      (d) => Number(d.createdAt) <= view && (query.where ?? []).every((w) => matches(d, w)),
    );
    const order = query.orderBy?.[0];
    rows = [...rows].sort((a, b) => {
      const x = order ? (field(a, order[0]) as number) : 0;
      const y = order ? (field(b, order[0]) as number) : 0;
      return x - y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    if (query.startAfter) {
      const at = rows.findIndex((d) => d.id === query.startAfter);
      if (at < 0) throw new Error('startAfter document not found');
      rows = rows.slice(at + 1);
    }
    const data = new Map(rows.slice(0, query.limit ?? 100).map((d) => [d.id, d]));
    const height = chain.height;
    const delay = chain.gate?.(query);
    if (delay) await delay;
    return { data, metadata: { height: BigInt(height), timeMs: BigInt(view) } };
  }

  chain.sdk = {
    documents: {
      query: async (q: Query) => (await run(q)).data,
      queryWithProof: run,
    },
    contracts: {
      fetch: async () => ({
        schemas: chain.hasSessions ? { testRun: {}, testSession: {} } : { testRun: {} },
      }),
    },
    dpns: { username: async () => undefined },
  };
  return chain;
}

export function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
