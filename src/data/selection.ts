// Which test's history is open. Test ids repeat across apps, so it is a pair.

export interface Selection {
  testId: string;
  /** Null for a link without `&app=`, until the shown app is known. */
  app: string | null;
}

/**
 * Keep a selection only while its app is the one shown, binding a link without
 * an app to it. `app` is null while the shown app is not known.
 */
export function bindSelection(selected: Selection | null, app: string | null): Selection | null {
  if (!selected || app === null) return selected;
  if (selected.app === null) return { testId: selected.testId, app };
  return selected.app === app ? selected : null;
}

/** A click on a test's row: open it, or close it if it is the open one. */
export function toggleSelection(
  current: Selection | null,
  app: string | undefined,
  testId: string,
): Selection | null {
  const row = { testId, app: app ?? null };
  return current?.testId === row.testId && current.app === row.app ? null : row;
}
