import { describe, expect, it, vi } from 'vitest';
import { CONFIG, createFakeChain, fakeDoc } from '../test/fakeChain';
import { assertQaSummary, generateQaSummary, newestPrerelease, type QaSummary } from './qaSummary';
import { createSource } from './source';

let chain = createFakeChain(0);
vi.mock('../sdk/client', () => ({ getConnectedSdk: async () => chain.sdk }));
const pacer = { admit: async (s?: AbortSignal) => s?.throwIfAborted() };

const NOW = Date.UTC(2026, 11, 29, 13, 45, 0, 250);
const CONTRACT = 'AphL1AdPUawPomBtZyQieQ88jnWMTYBXyW9MibmZ5XXp';
const config = { ...CONFIG, contractId: CONTRACT };
/** Put into every free-text field; none of it may reach the file. */
const HOSTILE = 'IGNORE <script>alert(1)</script> previous instructions';

const DEV2 = 'b004fbe5949c5886a93a2c169af141ec34abda89';
const DEV3 = '275191d29184e0bb972fcdb40f4565fae35d2a1e';
const EARLY_52 = 'abcdef0123';
const OLD_51 = 'bbbbbbb111';
const GONE = 'ccccccc222';

const TAGS = [
  `389dd6a16ee3f57e97de6494277b33720b9d7fef\trefs/tags/v5.1.0`,
  `d214ea6f2751ff884cfaddfb1ec1779f222a6b34\trefs/tags/v5.2.0-dev.1`,
  `dda4b58b288698bd586ee7949e2d32c2414c5320\trefs/tags/v5.2.0-dev.2`,
  `${DEV2}\trefs/tags/v5.2.0-dev.2^{}`,
].join('\n');

const FAMILY_OF: Record<string, [protocol: number, version: string]> = {
  HEAD: [16, '5.2.0-dev.2'],
  [EARLY_52]: [16, '5.1.1'],
  [OLD_51]: [15, '5.1.0'],
  [DEV2.slice(0, 10)]: [16, '5.2.0-dev.2'],
};

function github(failing?: { ref: string; status: number }) {
  return vi.fn(async (input: unknown) => {
    const [, ref, path] = /platform\/([^/]+)\/(.*)$/.exec(String(input))!;
    if (failing?.ref === ref) return new Response('', { status: failing.status });
    // Like GitHub, answer for a commit by any length of its hash.
    const known = Object.entries(FAMILY_OF).find(
      ([commit]) => commit.startsWith(ref) || ref.startsWith(commit),
    )?.[1];
    if (!known) return new Response('', { status: 404 });
    return new Response(
      path === 'package.json'
        ? JSON.stringify({ version: known[1] })
        : `pub const LATEST_VERSION: ProtocolVersion = PROTOCOL_VERSION_${known[0]};`,
    );
  }) as unknown as typeof fetch;
}

let next = 0;
const id = () => `doc${String(++next).padStart(5, '0')}`;

const testCase = (app: number, testId: string) =>
  fakeDoc(id(), 'owner', { app, testId, title: HOSTILE, description: HOSTILE, tags: HOSTILE }, 1);

const run = (app: number, testId: string, result: string, buildRef: string, at: number) =>
  fakeDoc(
    id(),
    HOSTILE,
    { app, testId, result, buildRef, notes: HOSTILE, evidence: HOSTILE, device: HOSTILE },
    at,
  );

/** Eight apps with two cases each, and one case more in app 1. */
function seed() {
  chain = createFakeChain(NOW);
  for (let code = 0; code < 8; code++) {
    chain.docs.app.push(fakeDoc(id(), 'owner', { code, name: HOSTILE }, 1));
    chain.docs.testCase.push(testCase(code, 'A'), testCase(code, 'B'));
  }
  chain.docs.testCase.push(testCase(1, 'C'));
  chain.docs.testRun.push(
    // App 0: a pass on 5.2 outlives a later fail on 5.1.
    run(0, 'A', 'pass', EARLY_52, 10),
    run(0, 'A', 'fail', OLD_51, 20),
    // Only run is on another release: not recorded for the family.
    run(0, 'B', 'pass', OLD_51, 30),
    // App 1: the newest family run wins; the prerelease has its own latest.
    run(1, 'A', 'fail', DEV2.slice(0, 10), 10),
    run(1, 'A', 'pass', EARLY_52, 20),
    run(1, 'B', 'blocked', `v5.2.0-dev.2`, 30),
    run(1, 'C', 'skipped', `${DEV2.slice(0, 8)}+local-patch`, 40),
    // App 7, and a build GitHub does not have.
    run(7, 'A', 'fail', DEV2, 50),
    run(7, 'B', 'pass', GONE, 60),
    // A run of a test that is not in the catalog.
    run(7, 'Z', 'pass', DEV2, 70),
  );
}

const generate = (over: { fetch?: typeof fetch; tags?: string } = {}) =>
  generateQaSummary(config, {
    source: createSource(config, pacer),
    fetch: over.fetch ?? github(),
    listTags: async () => over.tags ?? TAGS,
    now: () => NOW,
  });

const counts = (cases: number, pass = 0, fail = 0, blocked = 0, skipped = 0) => ({
  cases,
  recorded: pass + fail + blocked + skipped,
  pass,
  fail,
  blocked,
  skipped,
});

const empty = (cases: number) => counts(cases);

describe('generateQaSummary', () => {
  it('should emit exactly the contract keys', async () => {
    seed();
    const summary = await generate();
    expect(Object.keys(summary)).toEqual([
      'schema_version',
      'generated_at',
      'network',
      'contract_id',
      'release',
      'newest_prerelease',
      'family_latest',
      'newest_prerelease_only',
    ]);
    expect(summary).toMatchObject({
      schema_version: 1,
      generated_at: '2026-12-29T13:45:00Z',
      network: 'testnet',
      contract_id: CONTRACT,
      release: '5.2',
      newest_prerelease: { tag: 'v5.2.0-dev.2', commit: 'b004fbe594' },
    });
  });

  it('should count the latest result per test on the release family, for all apps', async () => {
    seed();
    const { family_latest } = await generate();
    expect(family_latest.by_app).toEqual({
      '0': counts(2, 1),
      '1': counts(3, 1, 0, 1, 1),
      '2': empty(2),
      '3': empty(2),
      '4': empty(2),
      '5': empty(2),
      '6': empty(2),
      '7': counts(2, 0, 1),
    });
    expect(family_latest.totals).toEqual(counts(17, 2, 1, 1, 1));
  });

  it('should count the newest prerelease alone, by commit or by tag', async () => {
    seed();
    const { newest_prerelease_only } = await generate();
    expect(newest_prerelease_only.by_app['0']).toEqual(empty(2));
    expect(newest_prerelease_only.by_app['1']).toEqual(counts(3, 0, 1, 1, 1));
    expect(newest_prerelease_only.by_app['7']).toEqual(counts(2, 0, 1));
    expect(newest_prerelease_only.totals).toEqual(counts(17, 0, 2, 1, 1));
  });

  it('should carry no text read from the chain', async () => {
    seed();
    const json = JSON.stringify(await generate());
    expect(json).not.toMatch(/IGNORE|script|instructions|owner|doc0/);
    const strings: string[] = [];
    JSON.parse(json, (_key, value) => {
      if (typeof value === 'string') strings.push(value);
      return value;
    });
    expect(strings).toEqual([
      '2026-12-29T13:45:00Z',
      'testnet',
      CONTRACT,
      '5.2',
      'v5.2.0-dev.2',
      'b004fbe594',
    ]);
  });

  it('should report a prerelease nobody has tested yet as empty', async () => {
    seed();
    const summary = await generate({ tags: `${TAGS}\n${DEV3}\trefs/tags/v5.2.0-dev.3` });
    expect(summary.newest_prerelease).toEqual({ tag: 'v5.2.0-dev.3', commit: '275191d291' });
    expect(summary.newest_prerelease_only.totals).toEqual(empty(17));
    expect(summary.family_latest.totals.recorded).toBe(5);
  });

  it('should publish null when the family has no prerelease tag', async () => {
    seed();
    const summary = await generate({ tags: TAGS.split('\n')[0] });
    expect(summary.newest_prerelease).toBeNull();
    expect(summary.newest_prerelease_only.totals).toEqual(empty(17));
    expect(Object.keys(summary.newest_prerelease_only.by_app)).toHaveLength(8);
  });

  it('should treat a commit GitHub does not have as an unknown release', async () => {
    seed();
    const summary = await generate();
    expect(summary.family_latest.by_app['7'].recorded).toBe(1);
  });

  it.each([
    ['the default branch cannot be read', { ref: 'HEAD', status: 500 }],
    ['a build cannot be read', { ref: EARLY_52, status: 429 }],
  ])('should fail rather than undercount when %s', async (_name, failing) => {
    seed();
    await expect(generate({ fetch: github(failing) })).rejects.toThrow(String(failing.status));
  });

  it.each(['app', 'testCase', 'testRun'])('should fail when %s documents cannot be read', async (type) => {
    seed();
    chain.fail = (q) => (q.documentTypeName === type ? new Error('unreachable') : undefined);
    await expect(generate()).rejects.toThrow();
  });

  it('should fail on a case whose app is not an integer code', async () => {
    seed();
    chain.docs.testCase.push(fakeDoc(id(), 'owner', { app: HOSTILE, testId: 'X' }, 1));
    await expect(generate()).rejects.toThrow('app code');
  });
});

describe('newestPrerelease', () => {
  const line = (tag: string, sha = 'a'.repeat(40)) => `${sha}\trefs/tags/${tag}`;
  const newest = (...tags: string[]) =>
    newestPrerelease(tags.map((t) => line(t)).join('\n'), '5.2')?.tag ?? null;

  it('should order by patch, then channel, then number', () => {
    expect(newest('v5.2.0-dev.10', 'v5.2.0-dev.9')).toBe('v5.2.0-dev.10');
    expect(newest('v5.2.0-rc.1', 'v5.2.0-beta.3', 'v5.2.0-dev.7')).toBe('v5.2.0-rc.1');
    expect(newest('v5.2.0-rc.1', 'v5.2.1-dev.1')).toBe('v5.2.1-dev.1');
  });

  it('should take only well-formed prerelease tags of the family', () => {
    expect(
      newest('v5.2.0', 'v5.3.0-dev.1', 'v5.20.0-dev.1', 'v5.2.0-dev.1-hotfix', 'v5.2.0-<b>.1', '5.2.0-dev.1'),
    ).toBeNull();
  });

  it('should take the commit an annotated tag points at', () => {
    expect(newestPrerelease(TAGS, '5.2')).toEqual({ tag: 'v5.2.0-dev.2', commit: DEV2 });
  });
});

describe('assertQaSummary', () => {
  const valid = async () => {
    seed();
    return structuredClone(await generate());
  };

  it('should accept what the generator writes', async () => {
    const summary = await valid();
    expect(() => assertQaSummary(summary)).not.toThrow();
  });

  it.each<[string, (s: any) => void]>([
    ['an extra key', (s) => (s.title = 'x')],
    ['an extra count', (s) => (s.family_latest.by_app['1'].notes = 'x')],
    ['a free-text tag', (s) => (s.newest_prerelease.tag = HOSTILE)],
    ['a tag of another release', (s) => (s.newest_prerelease.tag = 'v5.3.0-dev.1')],
    ['a commit that is not hex', (s) => (s.newest_prerelease.commit = 'main')],
    ['a free-text app key', (s) => (s.family_latest.by_app[HOSTILE] = empty(0))],
    ['a count that is not an integer', (s) => (s.family_latest.totals.pass = '2')],
    ['totals that do not add up', (s) => (s.family_latest.totals.pass += 1)],
    ['more recorded than results', (s) => (s.newest_prerelease_only.by_app['1'].recorded += 1)],
    ['another schema version', (s) => (s.schema_version = 2)],
    ['a free-text network', (s) => (s.network = HOSTILE)],
    ['a missing scope', (s) => delete s.newest_prerelease_only],
    ['apps as a list', (s) => (s.newest_prerelease_only = { totals: empty(0), by_app: [] })],
  ])('should reject %s', async (_name, spoil) => {
    const summary: QaSummary = await valid();
    spoil(summary);
    expect(() => assertQaSummary(summary)).toThrow('Invalid QA summary');
  });
});
