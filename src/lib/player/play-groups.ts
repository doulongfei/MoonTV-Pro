import type { PlayRecord, SearchResult } from '@/lib/types';

/** A missing selected group never silently falls back to another group's index. */
export function selectPlayGroup(
  source: SearchResult,
  groupId?: string,
  legacyName?: string
): SearchResult | null {
  if (!groupId && !legacyName) return source;
  const groups = source.play_groups || [];
  const matches = groups.filter((group) =>
    groupId ? group.id === groupId : group.name === legacyName
  );
  if (matches.length === 1) {
    const group = matches[0];
    return {
      ...source,
      episodes: group.episodes,
      episode_titles: group.episode_titles,
      play_group_id: group.id,
      play_source:
        group.identity === 'single' && !legacyName ? undefined : group.name,
    };
  }
  if (groupId) return source.play_group_id === groupId ? source : null;
  return !groups.length &&
    (!source.play_source || source.play_source === legacyName)
    ? source
    : null;
}

export function selectRecordedPlayGroup(
  source: SearchResult,
  record: PlayRecord
): SearchResult | null {
  return selectPlayGroup(source, record.play_group_id, record.play_source);
}

export function samePlaybackGroup(
  left: SearchResult,
  right: SearchResult
): boolean {
  return (
    left.source === right.source &&
    left.id === right.id &&
    (left.play_group_id || left.play_source || '') ===
      (right.play_group_id || right.play_source || '')
  );
}

/** Preserve the intended group/episode while exposing remaining groups for an explicit choice. */
export function unavailablePlayGroup(
  source: SearchResult,
  groupId: string | undefined,
  name: string | undefined,
  index: number,
  label?: string
): SearchResult {
  // Placeholder metadata must not allocate an array from an unchecked URL/local
  // history index. The caller still retains the exact intended index and label.
  const count = Math.max(
    1,
    Math.min(Number.isSafeInteger(index) && index >= 0 ? index + 1 : 1, 10000)
  );
  const labels = Array<string>(count).fill('');
  if (label && index >= 0 && index < count) labels[index] = label;
  return {
    ...source,
    play_group_id: groupId || `missing:${encodeURIComponent(name || '')}`,
    play_source: name,
    episodes: Array<string>(count).fill(''),
    episode_titles: labels,
  };
}
