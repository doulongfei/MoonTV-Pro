import { episodeIdentityKey } from './player/source-selection';
import type { PlayRecord } from './types';

export type WatchGroup = {
  key: string;
  entries: { key: string; record: PlayRecord }[];
  current: { key: string; record: PlayRecord };
};

/** Exact titles retain season/version labels. Missing identity never merges. */
function workKey(key: string, record: PlayRecord): string {
  const title = record.title?.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const year = record.year?.trim();
  const edition = record.play_source?.normalize('NFKC').trim() || '';
  if (Number.isSafeInteger(record.douban_id) && Number(record.douban_id) > 0)
    return `douban:${JSON.stringify([record.douban_id, title, edition])}`;
  // Matching known year, exact title and series episode count is conservative
  // evidence for legacy records; unknown years and single-item editions stay separate.
  if (title && /^\d{4}$/.test(year) && record.total_episodes > 1)
    return `series:${JSON.stringify([
      title,
      year,
      record.total_episodes,
      edition,
    ])}`;
  return `source:${key}`;
}

export function groupWatchRecords(
  records: Record<string, PlayRecord>
): WatchGroup[] {
  const grouped = new Map<string, WatchGroup['entries'][]>();
  Object.entries(records)
    .sort(([left], [right]) => left.localeCompare(right))
    .forEach(([key, record]) => {
      if (!record?.title || !key.includes('+')) return;
      const identity = workKey(key, record);
      const editions = grouped.get(identity) || [];
      const episode =
        record.episode_identity_version === 1 && record.episode_key
          ? record.episode_key
          : episodeIdentityKey(record.episode_title);
      // Same position with incompatible labels is evidence of a different cut or
      // episode order; different watch positions alone are not such evidence.
      const entries =
        editions.find((entries) =>
          entries.every(({ record: other }) => {
            const otherEpisode =
              other.episode_identity_version === 1 && other.episode_key
                ? other.episode_key
                : episodeIdentityKey(other.episode_title);
            return (
              record.index !== other.index ||
              !episode ||
              !otherEpisode ||
              episode === otherEpisode
            );
          })
        ) || [];
      if (!editions.includes(entries)) editions.push(entries);
      entries.push({ key, record });
      grouped.set(identity, editions);
    });
  return Array.from(grouped)
    .flatMap(([identity, editions]) =>
      editions.map((entries) => {
        const visible = entries
          .filter(({ record }) => !record.hidden_from_continue)
          .sort((a, b) => b.record.save_time - a.record.save_time);
        return visible.length
          ? {
              key: `${identity}:${entries[0].key}`,
              entries,
              current: visible[0],
            }
          : null;
      })
    )
    .filter((group): group is WatchGroup => group !== null)
    .sort((a, b) => b.current.record.save_time - a.current.record.save_time);
}

export function splitRecordKey(key: string): [string, string] {
  const separator = key.indexOf('+');
  return [key.slice(0, separator), key.slice(separator + 1)];
}

export function watchStatus(record: PlayRecord): {
  completed: boolean;
  label: string;
  detail: string;
} {
  const moreEpisodes =
    record.completed === true &&
    Number.isInteger(record.completed_episodes) &&
    record.total_episodes > Number(record.completed_episodes);
  const completed = record.completed === true && !moreEpisodes;
  const label = moreEpisodes
    ? '有新集可继续'
    : completed
    ? record.total_episodes > 1
      ? '已看完现有集数'
      : '已看完'
    : '继续观看';
  const episode = record.episode_title || `第 ${record.index} 集`;
  const time = formatWatchTime(record.play_time);
  const remaining = Math.max(0, record.total_time - record.play_time);
  const detail = `${episode} · ${time}${
    record.total_time > 0 && !completed
      ? ` · 本集剩余 ${formatWatchTime(remaining)}`
      : ''
  }`;
  return { completed, label, detail };
}

export function formatWatchTime(value: number): string {
  const seconds = Math.floor(Number.isFinite(value) ? Math.max(0, value) : 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours ? `${hours}:` : ''}${
    hours ? String(minutes).padStart(2, '0') : minutes
  }:${String(seconds % 60).padStart(2, '0')}`;
}

export function preserveRecordPresentation(
  previous: PlayRecord | undefined,
  next: PlayRecord
): PlayRecord {
  const result = { ...next };
  if (next.completed === undefined && previous) {
    result.completed = previous.completed;
    result.completed_at = previous.completed_at;
    result.completion_source = previous.completion_source;
    result.completed_episodes = previous.completed_episodes;
  }
  if (next.hidden_from_continue === undefined && previous)
    result.hidden_from_continue = previous.hidden_from_continue;
  if (next.douban_id === undefined && previous)
    result.douban_id = previous.douban_id;
  if (result.completed === false) {
    delete result.completed_at;
    delete result.completion_source;
    delete result.completed_episodes;
  }
  return result;
}
