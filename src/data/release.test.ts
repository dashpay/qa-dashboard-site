import { describe, expect, it } from 'vitest';
import type { TestCase, TestRun } from '../sdk/types';
import { buildMatrix, buildSummary, buildViews } from './compute';
import { commitOf, commitsToRead, createRelease, familyOfLabel, familyOfSource, fetchFamily } from './release';

const NO_SCOPE = { app: null, network: null, buildRef: null };

describe('build references', () => {
  it('should find the commit alone or inside a label', () => {
    expect(commitOf('3268f38852')).toBe('3268f38852');
    expect(commitOf('7a1d04792f+idtopup-fix')).toBe('7a1d04792f');
    expect(commitOf('v3.1-dev-83fc8c38')).toBe('83fc8c38');
    expect(commitOf('v3.1-dev+3942+3944')).toBeNull();
    expect(commitOf('v3.1-dev-countui')).toBeNull();
  });

  it('should read the family a label starts with', () => {
    expect(familyOfLabel('v5.2.0-dev.1')).toBe('5.2');
    expect(familyOfLabel('v3.1-dev-jun15')).toBe('3.1');
    expect(familyOfLabel('3268f38852')).toBeNull();
  });
});

describe('family of a commit', () => {
  it('should go by the protocol version while the package still has the old number', () => {
    expect(familyOfSource(16, '5.1.1')).toBe('5.2');
    expect(familyOfSource(15, '5.1.0-rc.1')).toBe('5.1');
  });

  it('should go by the package when it is ahead, or the protocol version is not listed', () => {
    expect(familyOfSource(16, '5.3.0-dev.1')).toBe('5.3');
    expect(familyOfSource(99, '7.0.0')).toBe('7.0');
  });

  const github = (versions: string, status = 200) =>
    (async (url: string) =>
      new Response(url.endsWith('package.json') ? '{"version":"5.1.1"}' : versions, { status })) as typeof fetch;

  it('should read both files, and claim nothing without a protocol version', async () => {
    const source = 'pub const LATEST_VERSION: ProtocolVersion = PROTOCOL_VERSION_16;';
    expect(await fetchFamily('abcdef0', github(source))).toBe('5.2');
    expect(await fetchFamily('abcdef0', github('moved'))).toBeNull();
    await expect(fetchFamily('abcdef0', github('', 404))).rejects.toThrow('404');
  });
});

describe('createRelease', () => {
  it('should read only commits it does not know yet', () => {
    const refs = ['bb3b2036e1', 'a40e2d6934', 'abcdef0123', 'fedcba9876', 'v5.2.0-dev.1'];
    expect(commitsToRead(refs, new Map([['abcdef0123', '5.2']]))).toEqual(['fedcba9876']);
  });

  it('should take the newest family among the builds until the default branch is known', () => {
    const refs = ['v5.9.0', 'v5.10.0', 'v5.2.0'];
    expect(createRelease(refs, new Map(), null).current).toBe('5.10');
    expect(createRelease(refs, new Map(), '5.2').current).toBe('5.2');
  });
});

describe('results by release family', () => {
  const release = createRelease([], new Map(), '5.2');
  const testCase: TestCase = {
    documentId: 'c', testId: 'T-1', title: 't', tier: 'Essential', layer: null, category: 'Core',
    tags: [], implStatus: 'unknown', app: 'A', raw: {},
  };
  const view = (...runs: Array<[TestRun['result'], string]>) =>
    // Oldest first.
    buildViews(
      [testCase],
      runs.map(([result, buildRef], i) => ({
        documentId: `r${i}`, testId: 'T-1', app: 'A', result, network: 'testnet', buildRef,
        executedAt: i + 1, raw: {},
      })),
      NO_SCOPE,
      release,
    );
  const latest = (...runs: Array<[TestRun['result'], string]>) => {
    const [v] = view(...runs);
    return [v.latestResult, v.latestOtherRelease];
  };

  it('should set apart a pass on another family, and one of an unknown build', () => {
    expect(latest(['pass', '3268f38852'])).toEqual(['pass', undefined]);
    expect(latest(['pass', 'bb3b2036e1'])).toEqual(['pass-other', '5.1']);
    expect(latest(['pass', 'a40e2d6934'])).toEqual(['pass-other', 'release unknown']);
  });

  it('should let no later run on another family replace a result on the current one', () => {
    expect(latest(['pass', 'v5.2.0'], ['fail', 'v5.1.3'])).toEqual(['pass', undefined]);
    expect(latest(['fail', 'v5.2.0'], ['pass', 'v5.1.3'])).toEqual(['fail', undefined]);
  });

  it('should keep a failure on another family a failure, with its release', () => {
    expect(latest(['fail', 'v5.1.3'])).toEqual(['fail', '5.1']);
  });

  it('should count it apart in the summary and the matrix', () => {
    const views = view(['pass', 'v5.1.3']);
    expect(buildSummary(views).resultCounts).toMatchObject({ pass: 0, 'pass-other': 1 });
    expect(buildMatrix(views).cells.get('Essential Core')!.counts).toMatchObject({ pass: 0, 'pass-other': 1 });
  });
});
