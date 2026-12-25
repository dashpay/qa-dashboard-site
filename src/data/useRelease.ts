import { useEffect, useMemo, useRef, useState } from 'react';
import type { TestRun } from '../sdk/types';
import { commitsToRead, createRelease, fetchFamily, type Release } from './release';

const LS_KEY = 'qa-dashboard.buildFamilies.v1';

function storedFamilies(): Map<string, string> {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(LS_KEY) ?? '{}')));
  } catch {
    return new Map();
  }
}

/** Release families of the builds in `runs`. `online` false reads nothing from
 *  GitHub, for data whose builds are not platform commits. */
export function useRelease(runs: TestRun[], online: boolean): Release {
  const [read, setRead] = useState(storedFamilies);
  const [head, setHead] = useState<string | null>(null);
  const triedRef = useRef(new Set<string>());

  const buildKey = useMemo(
    () => JSON.stringify([...new Set(runs.flatMap((r) => r.buildRef ?? []))].sort()),
    [runs],
  );
  const builds = useMemo(() => JSON.parse(buildKey) as string[], [buildKey]);

  useEffect(() => {
    if (!online) return;
    const once = (ref: string, use: (family: string) => void) => {
      if (triedRef.current.has(ref)) return;
      triedRef.current.add(ref);
      fetchFamily(ref).then(
        (family) => family && use(family),
        // Asked again when the builds next change; until then it is unknown.
        () => triedRef.current.delete(ref),
      );
    };
    once('HEAD', setHead);
    for (const commit of commitsToRead(builds, read)) {
      once(commit, (family) =>
        setRead((prev) => {
          const next = new Map(prev).set(commit, family);
          try {
            localStorage.setItem(LS_KEY, JSON.stringify(Object.fromEntries(next)));
          } catch {
            /* not remembered */
          }
          return next;
        }),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [builds, online]);

  return useMemo(
    () => createRelease(builds, read, online ? head : null),
    [builds, read, head, online],
  );
}
