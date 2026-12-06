/** Keep a local order draft while refreshed records arrive. New sources append. */
export function reconcileSourceOrder(
  draft: readonly string[],
  available: readonly string[]
): string[] {
  const allowed = new Set(available);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of [...draft, ...available]) {
    if (allowed.has(key) && !seen.has(key)) {
      seen.add(key);
      result.push(key);
    }
  }
  return result;
}

export function moveSourceOrder(
  order: readonly string[],
  key: string,
  direction: -1 | 1
): string[] {
  const next = [...order];
  const index = next.indexOf(key);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** The server stores every source; keep archived slots when ordering visible ones. */
export function completeSourceOrder(
  draft: readonly string[],
  sources: readonly { key: string; state: string }[]
): string[] {
  const active = reconcileSourceOrder(
    draft,
    sources
      .filter((source) => source.state !== 'archived')
      .map((source) => source.key)
  );
  let next = 0;
  return sources.map((source) =>
    source.state === 'archived' ? source.key : active[next++]
  );
}
