// The page's address as shareable state: which screen, which period.

export function readParam(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

/** Set or, with null, remove query parameters without adding a history entry. */
export function writeParams(params: Record<string, string | null>): void {
  try {
    const url = new URL(window.location.href);
    for (const [name, value] of Object.entries(params)) {
      if (value === null) url.searchParams.delete(name);
      else url.searchParams.set(name, value);
    }
    window.history.replaceState(window.history.state, '', url);
  } catch {
    /* the address stays as it was */
  }
}
