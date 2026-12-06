import type { SourceProbeResult } from '@/lib/player/probe';
import {
  episodeIdentityKey,
  getEpisodeUrl,
} from '@/lib/player/source-selection';
import type { SearchResult } from '@/lib/types';

type ObservationSource = Pick<
  SearchResult,
  | 'source'
  | 'id'
  | 'episodes'
  | 'episode_titles'
  | 'play_source'
  | 'play_group_id'
>;

export interface SourceProbeObservation {
  source: string;
  id: string;
  episodeKey: string;
  episodeIndex: number;
  playSource: string;
  url: string;
  checkedAt: number;
  result?: SourceProbeResult;
  error?: string;
}

function episodeScope(source: ObservationSource, index: number): string {
  const identity = episodeIdentityKey(source.episode_titles?.[index]);
  const unique =
    identity &&
    source.episode_titles?.filter(
      (label) => episodeIdentityKey(label) === identity
    ).length === 1;
  return unique ? `identity:${identity}` : `position:${index}`;
}

/** 仅用于本次观看的内存 Map；签名 URL 或版本变化后不沿用旧观测。 */
export function sourceObservationKey(
  source: ObservationSource,
  episodeIndex: number
): string | null {
  const url = getEpisodeUrl(source, episodeIndex + 1);
  if (!url) return null;
  return JSON.stringify([
    source.source,
    source.id,
    episodeScope(source, episodeIndex),
    source.play_group_id || source.play_source || '',
    url,
  ]);
}

export function createSourceProbeObservation(
  source: ObservationSource,
  episodeIndex: number,
  observation: Pick<SourceProbeObservation, 'checkedAt' | 'result' | 'error'>
): SourceProbeObservation | null {
  const url = getEpisodeUrl(source, episodeIndex + 1);
  if (!url) return null;
  return {
    source: source.source,
    id: source.id,
    episodeKey: episodeScope(source, episodeIndex),
    episodeIndex,
    playSource: source.play_source || '',
    url,
    ...observation,
  };
}

export function getSourceProbeObservation(
  observations: ReadonlyMap<string, SourceProbeObservation> | undefined,
  source: ObservationSource,
  episodeIndex: number
): SourceProbeObservation | undefined {
  const key = sourceObservationKey(source, episodeIndex);
  return key ? observations?.get(key) : undefined;
}
