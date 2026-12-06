import type { SearchResult } from '../types';

export interface SkipPreferences {
  intro: number;
  outro: number;
}
const memory = new Map<string, SkipPreferences>();
export const skipPreferenceKey = (source: SearchResult) =>
  `moontv:skip:v1:${JSON.stringify([
    source.source,
    source.id,
    source.play_source || '',
  ])}`;
const normalize = (
  value: Partial<SkipPreferences> | null
): SkipPreferences => ({
  intro:
    typeof value?.intro === 'number' && Number.isFinite(value.intro)
      ? Math.max(0, Math.min(600, Math.floor(value.intro)))
      : 0,
  outro:
    typeof value?.outro === 'number' && Number.isFinite(value.outro)
      ? Math.max(0, Math.min(600, Math.floor(value.outro)))
      : 0,
});
export function readSkipPreferences(key: string): SkipPreferences {
  const cached = memory.get(key);
  if (cached) return { ...cached };
  try {
    return normalize(JSON.parse(localStorage.getItem(key) || 'null'));
  } catch {
    return { intro: 0, outro: 0 };
  }
}
export function saveSkipPreferences(key: string, value: SkipPreferences) {
  const next = normalize(value);
  memory.set(key, next);
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* Preserve this session's preference. */
  }
  return next;
}
