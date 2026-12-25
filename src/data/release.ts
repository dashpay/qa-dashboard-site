// Which release family (5.1, 5.2, …) a recorded build belongs to.
//
// A run stores only its `buildRef`, nearly always a platform commit. The
// package version at that commit is not enough: a development branch keeps the
// previous release's number until its first prerelease, so early 5.2 builds say
// 5.1.1. The protocol version moves as soon as the branch does.

import type { DisplayResult, TestRun } from '../sdk/types';
import { KNOWN_BUILDS } from './knownBuilds';

/** The release family that introduced each protocol version. Add a row with
 *  every new one: without it, builds made before that family's first
 *  prerelease count as the family before. */
const FAMILY_OF_PROTOCOL: Record<number, string> = {
  11: '3.0',
  12: '4.0',
  13: '4.1',
  14: '5.0',
  15: '5.1',
  16: '5.2',
  17: '5.3',
};

const RAW = 'https://raw.githubusercontent.com/dashpay/platform';

export interface Release {
  /** The family under test now; null when nothing tells. */
  current: string | null;
  /** Family of a build, or null when it is not known. */
  familyOf: (buildRef: string | null) => string | null;
}

export const NO_RELEASE: Release = { current: null, familyOf: () => null };

export function compareFamilies(a: string, b: string): number {
  const [aMajor, aMinor] = a.split('.').map(Number);
  const [bMajor, bMinor] = b.split('.').map(Number);
  return aMajor - bMajor || aMinor - bMinor;
}

/** The commit a build reference names, alone or inside a label. */
export function commitOf(buildRef: string): string | null {
  return /(?:^|[-+@ ])([0-9a-f]{7,40})(?=$|[-+@ ])/i.exec(buildRef)?.[1].toLowerCase() ?? null;
}

/** The family a version or label starts with: "v5.2.0-dev.1", "v3.1-dev-x". */
export function familyOfLabel(label: string): string | null {
  const m = /^v?(\d+)\.(\d+)(?=[.\-+@ ]|$)/i.exec(label);
  return m ? `${m[1]}.${m[2]}` : null;
}

export function familyOfSource(protocolVersion: number, packageVersion: string): string | null {
  const byPackage = familyOfLabel(packageVersion);
  const byProtocol = FAMILY_OF_PROTOCOL[protocolVersion] ?? null;
  if (!byPackage || !byProtocol) return byProtocol ?? byPackage;
  // A family that kept the previous protocol version shows in its number only.
  return compareFamilies(byPackage, byProtocol) > 0 ? byPackage : byProtocol;
}

/** Read the family of a platform commit (or "HEAD", the default branch). */
export async function fetchFamily(ref: string, get: typeof fetch = fetch): Promise<string | null> {
  const read = async (path: string) => {
    const res = await get(`${RAW}/${ref}/${path}`);
    if (!res.ok) throw new Error(`${path} at ${ref}: HTTP ${res.status}`);
    return res.text();
  };
  const [versions, pkg] = await Promise.all([
    read('packages/rs-platform-version/src/version/mod.rs'),
    read('package.json'),
  ]);
  const protocol = /LATEST_VERSION: ProtocolVersion = PROTOCOL_VERSION_(\d+);/.exec(versions);
  // Without it an early build would pass for the family before: say nothing.
  if (!protocol) return null;
  return familyOfSource(Number(protocol[1]), String(JSON.parse(pkg).version));
}

/** Commits among these builds whose family has to be read from GitHub. */
export function commitsToRead(
  buildRefs: Iterable<string>,
  read: ReadonlyMap<string, string>,
): string[] {
  const commits = new Set<string>();
  for (const ref of buildRefs) {
    const commit = commitOf(ref);
    if (commit && !(commit in KNOWN_BUILDS) && !read.has(commit)) commits.add(commit);
  }
  return [...commits];
}

/**
 * `head` is the family of platform's default branch. Until it is known, the
 * newest family among the builds stands in for it.
 */
export function createRelease(
  buildRefs: Iterable<string>,
  read: ReadonlyMap<string, string>,
  head: string | null,
): Release {
  const familyOf = (buildRef: string | null) => {
    if (!buildRef) return null;
    const commit = commitOf(buildRef);
    const byCommit = commit ? (KNOWN_BUILDS[commit] ?? read.get(commit)) : undefined;
    return byCommit ?? familyOfLabel(buildRef);
  };
  let current = head;
  if (!current) {
    for (const ref of buildRefs) {
      const family = familyOf(ref);
      if (family && (!current || compareFamilies(family, current) > 0)) current = family;
    }
  }
  return { current, familyOf };
}

/** What to call the release of a run that is not on the current family;
 *  undefined when it is on it. */
export function otherRelease(run: TestRun, release: Release): string | undefined {
  if (!release.current) return undefined;
  const family = release.familyOf(run.buildRef);
  return family === release.current ? undefined : (family ?? 'release unknown');
}

export function displayResult(run: TestRun, release: Release): DisplayResult {
  return run.result === 'pass' && otherRelease(run, release) !== undefined
    ? 'pass-other'
    : run.result;
}
