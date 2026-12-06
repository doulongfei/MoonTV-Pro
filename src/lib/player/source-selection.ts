import type { PlayRecord, SearchResult } from '@/lib/types';

import { selectPlayGroup } from './play-groups';

const SUCCESS_STORAGE_KEY = 'moontv:successful-sources:v1';
export const SOURCE_SUCCESS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SUCCESS_RECORDS = 100;

export type EpisodeSource = Pick<SearchResult, 'episodes'> & {
  episode_titles?: string[];
};

export interface SourceSelectionContext {
  title: string;
  year?: string;
  /** 集数从 1 开始。 */
  episodeNumber: number;
  preferredSource?: string;
  preferredId?: string;
}

export interface SuccessfulSource {
  source: string;
  id: string;
  title: string;
  year?: string;
  episodeNumber: number;
  playGroupId?: string;
}

interface SuccessRecord extends SuccessfulSource {
  checkedAt: number;
}

export interface EpisodeMatch {
  /** 目标线路中的索引，从 0 开始；null 表示不能对应本集。 */
  index: number | null;
  exact: boolean;
  reason: 'title' | 'position' | 'unavailable' | 'ambiguous';
}

export function sourceKey(source: string, id: string) {
  return JSON.stringify([String(source), String(id)]);
}

export function getEpisodeUrl(
  source: Pick<SearchResult, 'episodes'>,
  episodeNumber: number
): string | null {
  if (!Number.isInteger(episodeNumber) || episodeNumber < 1) return null;
  const url = source.episodes?.[episodeNumber - 1];
  return typeof url === 'string' && url.trim() ? url.trim() : null;
}

export function episodeIdentityKey(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  const title = value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  // 只统一明确的集数写法；保留预告、上下篇、语言、版本等含义。
  const episode =
    title.match(/^(?:第)?0*(\d+)(?:集|话|期)?$/) ||
    title.match(/^(?:ep|episode)[._-]*0*(\d+)$/);
  return episode ? `episode:${Number(episode[1])}` : title;
}

/** 显示真实集名；没有集名时才使用来源中的位置。索引始终从 0 开始。 */
export function getEpisodeLabel(source: EpisodeSource, index: number): string {
  return source.episode_titles?.[index]?.trim() || `第 ${index + 1} 集`;
}

function numberedEpisodes(source: EpisodeSource): number[] | null {
  if (!source.episodes.length) return null;
  const numbers = source.episodes.map((_url, index) => {
    const raw = source.episode_titles?.[index]?.normalize('NFKC').trim();
    // 日期、预告、上下篇、语言和混合标签没有可推断的连续集号。
    if (!raw || /^\d{8}$/.test(raw.replace(/\s+/g, ''))) return null;
    const key = episodeIdentityKey(raw);
    if (!key?.startsWith('episode:')) return null;
    const number = Number(key.slice('episode:'.length));
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  });
  if (numbers.some((number) => number === null)) return null;
  const confirmed = numbers as number[];
  return new Set(confirmed).size === confirmed.length ? confirmed : null;
}

/** 仅在全部集名都是唯一明确集号时自然排序；否则保持来源顺序。 */
export function getEpisodeOrder(source: EpisodeSource): number[] {
  const indices = source.episodes.map((_url, index) => index);
  const numbers = numberedEpisodes(source);
  return numbers
    ? indices.sort((left, right) => numbers[left] - numbers[right])
    : indices;
}

export interface EpisodeNavigation {
  previousIndex: number | null;
  nextIndex: number | null;
  previousLabel: string | null;
  nextLabel: string | null;
  order: 'numbered' | 'source';
  missingPrevious: boolean;
  missingNext: boolean;
  hasMissingAdjacent: boolean;
}

/** 连播不跳过缺集、不循环到第一集；非标准标签仅沿明确的来源顺序移动。 */
export function getEpisodeNavigation(
  source: EpisodeSource,
  index: number
): EpisodeNavigation {
  const numbers = numberedEpisodes(source);
  const result: EpisodeNavigation = {
    previousIndex: null,
    nextIndex: null,
    previousLabel: null,
    nextLabel: null,
    order: numbers ? 'numbered' : 'source',
    missingPrevious: false,
    missingNext: false,
    hasMissingAdjacent: false,
  };
  if (!Number.isInteger(index) || index < 0 || index >= source.episodes.length)
    return result;

  const adjacent = (direction: -1 | 1) => {
    const candidate = numbers
      ? numbers.indexOf(numbers[index] + direction)
      : index + direction;
    const inside = candidate >= 0 && candidate < source.episodes.length;
    const available = inside && Boolean(getEpisodeUrl(source, candidate + 1));
    const beyond = numbers
      ? numbers.some((number) =>
          direction === 1 ? number > numbers[index] : number < numbers[index]
        )
      : inside;
    return {
      index: available ? candidate : null,
      missing: !available && beyond,
    };
  };
  const previous = adjacent(-1);
  const next = adjacent(1);
  return {
    ...result,
    previousIndex: previous.index,
    nextIndex: next.index,
    previousLabel:
      previous.index === null ? null : getEpisodeLabel(source, previous.index),
    nextLabel: next.index === null ? null : getEpisodeLabel(source, next.index),
    missingPrevious: previous.missing,
    missingNext: next.missing,
    hasMissingAdjacent: previous.missing || next.missing,
  };
}

export function resolveEpisodeMatch(
  current: EpisodeSource,
  target: EpisodeSource,
  currentIndex: number,
  requestedTitle?: string
): EpisodeMatch {
  const unavailable: EpisodeMatch = {
    index: null,
    exact: false,
    reason: 'unavailable',
  };
  if (!Number.isInteger(currentIndex) || currentIndex < 0) return unavailable;

  const currentTitle =
    requestedTitle?.trim() || current.episode_titles?.[currentIndex]?.trim();
  const targetHasTitles = target.episode_titles?.some((title) => title?.trim());
  if (currentTitle && targetHasTitles) {
    const wantedTitle = episodeIdentityKey(currentTitle);
    const matchingIndices = (target.episode_titles || []).reduce<number[]>(
      (indices, title, index) => {
        if (
          title &&
          episodeIdentityKey(title) === wantedTitle &&
          getEpisodeUrl(target, index + 1)
        ) {
          indices.push(index);
        }
        return indices;
      },
      []
    );
    if (matchingIndices.length === 1) {
      return { index: matchingIndices[0], exact: true, reason: 'title' };
    }
    return {
      ...unavailable,
      reason: matchingIndices.length > 1 ? 'ambiguous' : 'unavailable',
    };
  }

  return getEpisodeUrl(target, currentIndex + 1)
    ? { index: currentIndex, exact: false, reason: 'position' }
    : unavailable;
}

export function resolveEpisodeIndex(
  current: EpisodeSource,
  target: EpisodeSource,
  currentIndex: number
): number | null {
  return resolveEpisodeMatch(current, target, currentIndex).index;
}

export interface ResumeEpisodeMatch {
  index: number | null;
  confirmed: boolean;
  reason:
    | 'identity'
    | 'legacy-position'
    | 'unavailable'
    | 'ambiguous'
    | 'version';
}

/** A saved position belongs to an episode identity, not its latest array order. */
export function resolveResumeEpisode(
  record: PlayRecord,
  target: SearchResult
): ResumeEpisodeMatch {
  const unavailable: ResumeEpisodeMatch = {
    index: null,
    confirmed: false,
    reason: 'unavailable',
  };
  if (record.play_group_id && record.play_group_id !== target.play_group_id)
    return { ...unavailable, reason: 'version' };
  if (
    !record.play_group_id &&
    record.play_source &&
    target.play_source &&
    record.play_source !== target.play_source
  )
    return { ...unavailable, reason: 'version' };

  const key = record.episode_key || episodeIdentityKey(record.episode_title);
  if (key) {
    const matches = (target.episode_titles || []).reduce<number[]>(
      (indices, label, index) => {
        if (
          episodeIdentityKey(label) === key &&
          getEpisodeUrl(target, index + 1)
        )
          indices.push(index);
        return indices;
      },
      []
    );
    if (matches.length === 1)
      return { index: matches[0], confirmed: true, reason: 'identity' };
    return {
      ...unavailable,
      reason: matches.length > 1 ? 'ambiguous' : 'unavailable',
    };
  }

  return getEpisodeUrl(target, record.index)
    ? { index: record.index - 1, confirmed: false, reason: 'legacy-position' }
    : unavailable;
}

function contentKey(title: string, year?: string) {
  return JSON.stringify([
    title.normalize('NFKC').trim().toLowerCase(),
    year || '',
  ]);
}

function readSuccessRecords(now: number): SuccessRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const saved: unknown = JSON.parse(
      window.localStorage.getItem(SUCCESS_STORAGE_KEY) || '[]'
    );
    if (!Array.isArray(saved)) return [];
    return saved.filter((item): item is SuccessRecord => {
      if (!item || typeof item !== 'object') return false;
      const record = item as Partial<SuccessRecord>;
      return (
        typeof record.source === 'string' &&
        typeof record.id === 'string' &&
        typeof record.title === 'string' &&
        (record.year === undefined || typeof record.year === 'string') &&
        (record.playGroupId === undefined ||
          typeof record.playGroupId === 'string') &&
        typeof record.episodeNumber === 'number' &&
        Number.isInteger(record.episodeNumber) &&
        record.episodeNumber > 0 &&
        typeof record.checkedAt === 'number' &&
        Number.isFinite(record.checkedAt) &&
        record.checkedAt <= now &&
        now - record.checkedAt < SOURCE_SUCCESS_TTL_MS
      );
    });
  } catch {
    return [];
  }
}

/** 仅在真正播放成功后记录，不保存影片 URL 或一次探测结果。 */
export function recordSuccessfulSource(
  source: SuccessfulSource,
  now = Date.now()
) {
  if (
    typeof window === 'undefined' ||
    !source.title.trim() ||
    !source.source ||
    !source.id ||
    !Number.isInteger(source.episodeNumber) ||
    source.episodeNumber < 1
  )
    return;

  const records = readSuccessRecords(now).filter(
    (record) =>
      !(
        contentKey(record.title, record.year) ===
          contentKey(source.title, source.year) &&
        record.episodeNumber === source.episodeNumber &&
        sourceKey(record.source, record.id) ===
          sourceKey(source.source, source.id)
      )
  );
  records.unshift({
    source: source.source,
    id: source.id,
    title: source.title,
    year: source.year,
    episodeNumber: source.episodeNumber,
    ...(source.playGroupId ? { playGroupId: source.playGroupId } : {}),
    checkedAt: now,
  });
  try {
    window.localStorage.setItem(
      SUCCESS_STORAGE_KEY,
      JSON.stringify(records.slice(0, MAX_SUCCESS_RECORDS))
    );
  } catch {
    // 存储不可用时仍保持现有线路顺序。
  }
}

export function getRecentSuccessfulSource(
  context: Omit<SourceSelectionContext, 'episodeNumber'> & {
    episodeNumber?: number;
  },
  now = Date.now()
): SuccessRecord | undefined {
  return readSuccessRecords(now)
    .filter(
      (record) =>
        contentKey(record.title, record.year) ===
          contentKey(context.title, context.year) &&
        (context.episodeNumber === undefined ||
          record.episodeNumber === context.episodeNumber)
    )
    .sort((a, b) => b.checkedAt - a.checkedAt)[0];
}

/** 初始选择只用已有资料与近期成功记录，不发起任何请求。 */
export function selectInitialSource(
  sources: readonly SearchResult[],
  context: SourceSelectionContext,
  now = Date.now()
): SearchResult | undefined {
  const eligible = sources.filter(
    (source) =>
      source.source_state !== 'paused' &&
      source.source_state !== 'archived' &&
      getEpisodeUrl(source, context.episodeNumber)
  );
  const preferred = eligible.find(
    (source) =>
      source.source === context.preferredSource &&
      source.id === context.preferredId
  );
  if (preferred) return preferred;

  const records = readSuccessRecords(now)
    .filter(
      (record) =>
        contentKey(record.title, record.year) ===
          contentKey(context.title, context.year) &&
        record.episodeNumber === context.episodeNumber
    )
    .sort((a, b) => b.checkedAt - a.checkedAt);
  for (const record of records) {
    const successful = eligible.find(
      (source) => source.source === record.source && source.id === record.id
    );
    if (successful) {
      const group = selectPlayGroup(successful, record.playGroupId);
      if (group && getEpisodeUrl(group, context.episodeNumber)) return group;
    }
  }
  return eligible[0];
}
