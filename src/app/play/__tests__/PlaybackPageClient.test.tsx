/* eslint-env jest */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import Artplayer from 'artplayer';

import {
  deletePlayRecord,
  generateStorageKey,
  getAllPlayRecords,
  savePlayRecord,
} from '@/lib/db.client';
import { emptyPlaybackMetrics } from '@/lib/player/metrics';
import { recordSuccessfulSource } from '@/lib/player/source-selection';
import type { PlaybackAttachOptions } from '@/lib/player/types';
import { streamSearch } from '@/lib/search-stream';
import type { PlayRecord, SearchResult } from '@/lib/types';
import { usePlaybackSession } from '@/hooks/usePlaybackSession';

import EpisodeSelector from '@/components/EpisodeSelector';

import PlaybackPageClient from '../PlaybackPageClient';

jest.mock('artplayer', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/hooks/usePlaybackSession', () => ({
  usePlaybackSession: jest.fn(),
}));
jest.mock('@/lib/db.client', () => ({
  deletePlayRecord: jest.fn(),
  getAllPlayRecords: jest.fn(),
  savePlayRecord: jest.fn(async () => undefined),
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  isFavorited: jest.fn(async () => false),
  saveFavorite: jest.fn(async () => undefined),
  deleteFavorite: jest.fn(async () => undefined),
  subscribeToDataUpdates: jest.fn(() => () => undefined),
}));
jest.mock('@/lib/player/preferences', () => ({
  usePlaybackPreferences: () => ({
    preferences: { mode: 'smooth', diagnostics: false },
    setPreferences: jest.fn(),
  }),
}));
jest.mock('@/lib/player/source-selection', () => ({
  ...jest.requireActual('@/lib/player/source-selection'),
  recordSuccessfulSource: jest.fn(),
}));
jest.mock('@/lib/search-stream', () => ({
  ...jest.requireActual('@/lib/search-stream'),
  streamSearch: jest.fn(),
}));
jest.mock('@/lib/utils', () => ({ processImageUrl: (url: string) => url }));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/EpisodeSelector', () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));

type Session = ReturnType<typeof usePlaybackSession>;
type Attachment = {
  video: HTMLVideoElement;
  url: string;
  options: PlaybackAttachOptions;
  detach: jest.Mock;
};
type SearchStream = {
  signal: AbortSignal;
  deliver: (results: SearchResult[]) => void;
  finish: () => void;
};
type DetailRequest = { source: string; signal?: AbortSignal | null };

const mockSessionHook = jest.mocked(usePlaybackSession);
const mockSearch = jest.mocked(streamSearch);
const mockRecords = jest.mocked(getAllPlayRecords);
const mockSave = jest.mocked(savePlayRecord);
const mockDelete = jest.mocked(deletePlayRecord);
const mockSuccess = jest.mocked(recordSuccessfulSource);
const mockSelector = jest.mocked(EpisodeSelector);
const mockArt = Artplayer as unknown as jest.Mock;
const originalFetch = global.fetch;

let playback: Session;
let intentPaused = false;
let attachments: Attachment[];
let streams: SearchStream[];
let detailRequests: DetailRequest[];
let details: Map<string, SearchResult | Promise<SearchResult>>;

function film(source: string, count = 3): SearchResult {
  return {
    source,
    id: `${source}-id`,
    source_name: `${source} 线路`,
    title: '测试剧',
    year: '2026',
    poster: 'https://images.invalid/poster.jpg',
    episodes: Array.from(
      { length: count },
      (_, index) =>
        `https://media.invalid/${source}/${index + 1}.m3u8?token=fresh`
    ),
    episode_titles: Array.from(
      { length: count },
      (_, index) => `第${index + 1}集`
    ),
  };
}

function record(detail: SearchResult, episode = 3, time = 16): PlayRecord {
  return {
    title: detail.title,
    source_name: detail.source_name,
    year: detail.year,
    cover: detail.poster,
    index: episode,
    total_episodes: 3,
    play_time: time,
    total_time: 1200,
    save_time: 1,
    search_title: detail.title,
  };
}

function enter(detail: SearchResult, episode?: number) {
  const query = new URLSearchParams({
    source: detail.source,
    id: detail.id,
    title: detail.title,
    year: detail.year,
  });
  if (episode !== undefined) query.set('episode', String(episode));
  window.history.replaceState(null, '', `/play?${query}`);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function deliverSources(results: SearchResult[]) {
  await waitFor(() => expect(streams.length).toBeGreaterThan(0));
  await act(async () => {
    streams[streams.length - 1].deliver(results);
  });
}

async function ready(
  attachment: Attachment,
  time = attachment.options.startTime || 0
) {
  await act(async () => {
    attachment.video.currentTime = time;
    Object.defineProperties(attachment.video, {
      paused: { configurable: true, value: false },
      readyState: { configurable: true, value: 4 },
      duration: { configurable: true, value: 1200 },
    });
    playback.status = 'playing';
    playback.state = { ...playback.state, status: 'playing', ready: true };
    attachment.options.onReady?.();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  intentPaused = false;
  attachments = [];
  streams = [];
  detailRequests = [];
  details = new Map();
  mockRecords.mockResolvedValue({});
  mockSave.mockResolvedValue(undefined);

  playback = {
    attach: jest.fn((video, url, options = {}) => {
      const detach = jest.fn();
      attachments.push({ video, url, options, detach });
      return detach;
    }),
    destroy: jest.fn(),
    retry: jest.fn(),
    getPlaybackIntent: jest.fn(() => ({
      paused: intentPaused,
      playbackRate: 1,
    })),
    setQuality: jest.fn(),
    status: 'loading',
    state: { status: 'loading', ready: false, error: null, engine: 'hls.js' },
    metrics: emptyPlaybackMetrics(),
    levels: [],
    selectedQuality: -1,
    copyDiagnostics: jest.fn(async () => true),
    exportDiagnostics: jest.fn(() => '{}'),
  };
  mockSessionHook.mockReturnValue(playback);

  mockArt.mockImplementation(
    (options: { container: HTMLElement; url: string }) => {
      const video = document.createElement('video');
      Object.defineProperties(video, {
        duration: { configurable: true, value: 1200 },
        paused: { configurable: true, value: false },
      });
      video.play = jest.fn(async () => undefined);
      video.pause = jest.fn();
      const player = document.createElement('div');
      player.appendChild(video);
      options.container.appendChild(player);
      return {
        video,
        option: { url: options.url },
        template: { $player: player },
        loading: { show: true },
        mask: { show: true },
        volume: 0.7,
        muted: false,
        get duration() {
          return video.duration;
        },
        get currentTime() {
          return video.currentTime;
        },
        set currentTime(time: number) {
          video.currentTime = time;
        },
        get playbackRate() {
          return video.playbackRate;
        },
        set playbackRate(rate: number) {
          video.playbackRate = rate;
        },
        on: jest.fn(),
        off: jest.fn(),
        play: jest.fn(async () => undefined),
        pause: jest.fn(),
        destroy: jest.fn(),
      };
    }
  );

  mockSelector.mockImplementation(
    ({ availableSources = [], onSourceChange, totalEpisodes, onChange }) => (
      <section aria-label='测试选集与线路'>
        {availableSources.map((source) => (
          <button
            key={source.source}
            type='button'
            onClick={() =>
              onSourceChange?.(source.source, source.id, source.title)
            }
          >
            选择 {source.source}
          </button>
        ))}
        {Array.from({ length: totalEpisodes }, (_, index) => (
          <button key={index} type='button' onClick={() => onChange?.(index)}>
            播放第 {index + 1} 集
          </button>
        ))}
      </section>
    )
  );

  mockSearch.mockImplementation(
    (_query, signal, onResults) =>
      new Promise((resolve) => {
        const finish = () => resolve({ partial: false });
        streams.push({ signal, deliver: onResults, finish });
        signal.addEventListener('abort', finish, { once: true });
      })
  );

  // Delayed bodies deliberately may finish after cancellation. The page must
  // still reject a stale selection even when transport completion races abort.
  global.fetch = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);
      const source = url.searchParams.get('source') || '';
      detailRequests.push({ source, signal: init?.signal });
      const response = details.get(source);
      if (!response) throw new Error(`Unexpected detail request: ${source}`);
      return { ok: true, json: () => Promise.resolve(response) } as Response;
    }
  ) as typeof fetch;
});

afterEach(async () => {
  await act(async () => {
    cleanup();
  });
  global.fetch = originalFetch;
});

describe('playback page session integration', () => {
  it('attaches the requested third episode before background search finishes and refuses a source missing that episode', async () => {
    const original = film('a');
    const missing = film('short', 2);
    details.set('a', original);
    details.set('short', missing);
    mockRecords.mockResolvedValue({
      [generateStorageKey(original.source, original.id)]: record(original),
    });
    enter(original);
    render(<PlaybackPageClient />);

    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(original.episodes[2]);
    expect(attachments[0].options.startTime).toBe(16);
    expect(mockSave).not.toHaveBeenCalled();
    expect(streams).toHaveLength(1);
    expect(streams[0].signal.aborted).toBe(false);
    // No stream.finish() is called: the first media session is already active.
    await ready(attachments[0]);
    await deliverSources([missing]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '选择 short' }));
    });

    expect(attachments).toHaveLength(1);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockSave.mock.calls.every(([source]) => source === 'a')).toBe(true);
    expect(new URL(window.location.href).searchParams.get('source')).toBe('a');
  });

  it('preserves playback intent and position after a failure, refreshes the selected URL, and commits only after onReady', async () => {
    const original = film('a');
    const fresh = film('b');
    const stale = {
      ...fresh,
      episodes: fresh.episodes.map((url) => url.replace('fresh', 'expired')),
    };
    details.set('a', original);
    details.set('b', fresh);
    mockRecords.mockResolvedValue({
      [generateStorageKey(original.source, original.id)]: record(original),
    });
    enter(original);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 120);
    await deliverSources([stale]);
    mockSave.mockClear();
    mockSuccess.mockClear();

    // Recovery may reset the element before failing. Its temporary zero and
    // missing metadata must not replace the last committed 120-second position.
    attachments[0].video.currentTime = 0;
    Object.defineProperties(attachments[0].video, {
      paused: { configurable: true, value: true },
      readyState: { configurable: true, value: 0 },
      duration: { configurable: true, value: Number.NaN },
    });
    playback.status = 'failed';
    playback.state = {
      ...playback.state,
      status: 'failed',
      error: '测试线路中断',
    };
    view.rerender(<PlaybackPageClient />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '选择 b' }));
    });
    await waitFor(() => expect(attachments).toHaveLength(2));

    expect(detailRequests.some((request) => request.source === 'b')).toBe(true);
    expect(attachments[1].url).toBe(fresh.episodes[2]);
    expect(attachments[1].options).toMatchObject({
      startTime: 120,
      paused: false,
    });
    expect(mockSave).toHaveBeenCalledWith(
      'a',
      'a-id',
      expect.objectContaining({ play_time: 120, total_time: 1200 })
    );
    expect(mockSave.mock.calls.some(([source]) => source === 'b')).toBe(false);
    expect(mockSuccess).not.toHaveBeenCalled();
    expect(new URL(window.location.href).searchParams.get('source')).toBe('a');

    await ready(attachments[1]);
    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith(
        'b',
        'b-id',
        expect.objectContaining({ index: 3, play_time: 120 })
      )
    );
    expect(mockSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'b', episodeNumber: 3 })
    );
    expect(new URL(window.location.href).searchParams.get('source')).toBe('b');
    expect(mockDelete).not.toHaveBeenCalled();

    // A real user seek to zero with usable metadata is a valid position,
    // including after recovery: the previous 120-second snapshot must not win.
    attachments[1].video.currentTime = 0;
    expect(attachments[1].video.readyState).toBeGreaterThanOrEqual(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '选择 a' }));
    });
    await waitFor(() => expect(attachments).toHaveLength(3));
    expect(attachments[2].options).toMatchObject({
      startTime: 0,
      paused: false,
    });
  });

  it('invalidates an unready candidate immediately and ignores detail bodies that finish after cancellation', async () => {
    const original = film('a');
    const candidate = film('b');
    const pending = film('c');
    const lateDetail = deferred<SearchResult>();
    details.set('a', original);
    details.set('b', candidate);
    details.set('c', lateDetail.promise);
    mockRecords.mockResolvedValue({
      [generateStorageKey(original.source, original.id)]: record(original),
    });
    enter(original);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0]);
    await deliverSources([candidate, pending]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '选择 b' }));
    });
    await waitFor(() => expect(attachments).toHaveLength(2));
    const staleReady = attachments[1].options.onReady;
    mockSave.mockClear();
    mockSuccess.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '选择 c' }));
    });
    await waitFor(() =>
      expect(detailRequests.some((request) => request.source === 'c')).toBe(
        true
      )
    );
    await act(async () => {
      staleReady?.();
    });
    expect(mockSuccess).not.toHaveBeenCalled();
    expect(mockSave.mock.calls.some(([source]) => source === 'b')).toBe(false);
    expect(new URL(window.location.href).searchParams.get('source')).toBe('a');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '选择 a' }));
    });
    await waitFor(() => expect(attachments).toHaveLength(3));
    expect(
      detailRequests.find((request) => request.source === 'c')?.signal?.aborted
    ).toBe(true);
    expect(attachments[2].options.startTime).toBe(16);
    await act(async () => {
      lateDetail.resolve(pending);
    });
    expect(attachments).toHaveLength(3);
    expect(attachments[2].url).toBe(original.episodes[2]);
    await ready(attachments[2]);
    await act(async () => {
      staleReady?.();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe('a');
    expect(mockSave.mock.calls.every(([source]) => source === 'a')).toBe(true);
    expect(
      mockSuccess.mock.calls.every(([value]) => value.source === 'a')
    ).toBe(true);
  });

  it('does not silently start episode one when either a saved or explicit episode is unavailable', async () => {
    const short = film('a', 2);
    details.set('a', short);
    for (const explicitEpisode of [undefined, 3]) {
      mockRecords.mockResolvedValue({
        [generateStorageKey(short.source, short.id)]: record(
          short,
          explicitEpisode ? 1 : 3
        ),
      });
      enter(short, explicitEpisode);
      const view = render(<PlaybackPageClient />);
      await screen.findByText(/当前线路没有.*第 3 集/);
      expect(attachments).toHaveLength(0);
      expect(mockSave).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockSuccess).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '播放第 2 集' })).toBeTruthy();
      await act(async () => {
        view.unmount();
      });
    }
  });

  it('keeps an explicit source choice when the initial history lookup finishes later', async () => {
    const first = film('a');
    const chosen = film('b');
    const lateHistory = deferred<Record<string, PlayRecord>>();
    details.set('a', first);
    details.set('b', chosen);
    mockRecords.mockReturnValue(lateHistory.promise);
    const query = new URLSearchParams({ title: first.title, year: first.year });
    window.history.replaceState(null, '', `/play?${query}`);
    render(<PlaybackPageClient />);

    await deliverSources([first, chosen]);
    expect(attachments).toHaveLength(0);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '选择 b' }));
    });
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(chosen.episodes[0]);
    await ready(attachments[0], 42);

    await act(async () => {
      lateHistory.resolve({
        [generateStorageKey(first.source, first.id)]: record(first),
      });
    });
    await act(async () => {
      streams[0].finish();
    });
    expect(attachments).toHaveLength(1);
    expect(attachments[0].video.currentTime).toBe(42);
    expect(new URL(window.location.href).searchParams.get('source')).toBe('b');
    expect(mockSave.mock.calls.every(([source]) => source === 'b')).toBe(true);
    expect(
      mockSuccess.mock.calls.every(([value]) => value.source === 'b')
    ).toBe(true);
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
