export interface PlaybackEntry {
  source: string;
  id: string;
  title: string;
  year: string;
  query: string;
  type: string;
  episode: number;
  aggregate: boolean;
  group: string;
}

export function readPlaybackEntry(
  params: Pick<URLSearchParams, 'get'>
): PlaybackEntry {
  const requestedEpisode = Number(params.get('episode'));
  return {
    source: params.get('source') || '',
    id: params.get('id') || '',
    title: params.get('title') || '',
    year: params.get('year') || '',
    query: params.get('stitle') || '',
    type: params.get('stype') || '',
    episode:
      Number.isInteger(requestedEpisode) && requestedEpisode > 0
        ? requestedEpisode
        : 0,
    aggregate: ['true', '1'].includes(params.get('prefer') || ''),
    group: params.get('group') || '',
  };
}

export function playbackEntryKey(entry: PlaybackEntry): string {
  return JSON.stringify(entry);
}

export interface PlaybackHistoryState {
  status: 'idle' | 'pending' | 'loaded' | 'error' | 'conflict';
  delayed?: boolean;
  needsConfirmation?: boolean;
  message?: string;
}

export interface PlaybackHistoryConflict {
  server: { summary: string; warning?: string };
  local: { summary: string; warning?: string };
}

export interface PlaybackPageTimings {
  historyMs: number | null;
  detailMs: number | null;
  playerModuleMs: number | null;
  operationToReadyMs: number | null;
  entryToReadyMs: number | null;
}

export function emptyPlaybackPageTimings(): PlaybackPageTimings {
  return {
    historyMs: null,
    detailMs: null,
    playerModuleMs: null,
    operationToReadyMs: null,
    entryToReadyMs: null,
  };
}
