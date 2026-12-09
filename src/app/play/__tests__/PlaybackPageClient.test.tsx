/* eslint-env jest */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import Artplayer from 'artplayer';

import {
  deletePlayRecord,
  generateStorageKey,
  getAllPlayRecords,
  loadPlayRecord,
  savePlayRecord,
} from '@/lib/db.client';
import { parsePlaySources } from '@/lib/play-source';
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
  loadPlayRecord: jest.fn(),
  flushPlayRecordWrites: jest.fn(),
  savePlayRecord: jest.fn(async () => undefined),
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  isFavorited: jest.fn(async () => false),
  saveFavorite: jest.fn(async () => undefined),
  deleteFavorite: jest.fn(async () => undefined),
  subscribeToDataUpdates: jest.fn(() => () => undefined),
}));
jest.mock('@/lib/player/preferences', () => {
  const actual = jest.requireActual('@/lib/player/preferences');
  return {
    ...actual,
    usePlaybackPreferences: () => ({
      preferences: actual.DEFAULT_PLAYBACK_PREFERENCES,
      setPreferences: mockSetPreferences,
    }),
  };
});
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
type DetailRequest = {
  source: string;
  fresh: boolean;
  signal?: AbortSignal | null;
};

const mockSetPreferences = jest.fn();
const mockSessionHook = jest.mocked(usePlaybackSession);
const mockSearch = jest.mocked(streamSearch);
const mockRecords = jest.mocked(getAllPlayRecords);
const mockLoadRecord = jest.mocked(loadPlayRecord);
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
    episode_title: `第${episode}集`,
    episode_key: `episode:${episode}`,
    episode_identity_version: 1,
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
  mockLoadRecord.mockImplementation(async (source, id) => {
    const records = await mockRecords();
    const saved = records[generateStorageKey(source, id)];
    return saved ? { status: 'found', record: saved } : { status: 'empty' };
  });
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
    setPaused: jest.fn(),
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
        notice: { show: false },
        controls: { show: true },
        setting: {
          find: jest.fn(),
          check: jest.fn(),
          add: jest.fn(),
          update: jest.fn(),
          remove: jest.fn(),
        },
        volume: 0.7,
        muted: false,
        get playing() {
          return !video.paused && !video.ended;
        },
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
    ({
      availableSources = [],
      onSourceChange,
      totalEpisodes,
      onChange,
      currentVideo,
      onGroupChange,
    }) => (
      <section aria-label='测试选集与线路'>
        {currentVideo?.play_groups?.map((group) => (
          <button
            key={group.id}
            type='button'
            onClick={() => onGroupChange?.(group.id)}
          >
            切换组 {group.name}
          </button>
        ))}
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
      detailRequests.push({
        source,
        fresh: url.searchParams.get('fresh') === '1',
        signal: init?.signal,
      });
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
  it('restores volume, mute and exact regular speed on a new page entry', async () => {
    const source = film('a');
    localStorage.setItem(
      'moontv:playback-preferences:v1',
      JSON.stringify({ volume: 0.2, muted: true, rate: 1.25 })
    );
    details.set('a', source);
    enter(source, 1);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(mockArt.mock.calls[0][0].volume).toBe(0.2);
    expect(mockArt.mock.results[0].value.muted).toBe(true);
    expect(attachments[0].options.playbackRate).toBe(1.25);
  });

  it('clears the spinner and marks the current source failed at a terminal failure', async () => {
    const source = film('a');
    details.set('a', source);
    enter(source, 1);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    const art = mockArt.mock.results[0].value;
    playback.status = 'failed';
    playback.state = { ...playback.state, status: 'failed', error: '测试失败' };
    view.rerender(<PlaybackPageClient />);
    expect(art.loading.show).toBe(false);
    expect(
      mockSelector.mock.calls[mockSelector.mock.calls.length - 1][0]
        .currentState
    ).toBe('failed');
  });

  it('exits webpage fullscreen with Escape and leaves browser navigation shortcuts untouched', async () => {
    const source = film('a');
    details.set('a', source);
    enter(source, 1);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    const art = mockArt.mock.results[0].value;
    art.fullscreenWeb = true;
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(art.fullscreenWeb).toBe(false);
    const navigation = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    art.template.$player.dispatchEvent(navigation);
    expect(navigation.defaultPrevented).toBe(false);
    expect(attachments).toHaveLength(1);
  });

  it('cancels the end countdown when the viewer seeks back without playing', async () => {
    const source = film('a');
    details.set('a', source);
    enter(source, 1);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 1200);
    const art = mockArt.mock.results[0].value;
    const ended = art.on.mock.calls.find(
      ([event]: [string]) => event === 'video:ended'
    )[1];
    const seeking = art.on.mock.calls.find(
      ([event]: [string]) => event === 'video:seeking'
    )[1];
    jest.useFakeTimers();
    try {
      playback.status = 'ended';
      act(() => {
        ended();
        view.rerender(<PlaybackPageClient />);
      });
      expect(
        screen.getByRole('button', { name: '取消连播' })
      ).toBeInTheDocument();
      act(() => {
        art.video.currentTime = 100;
        seeking();
      });
      act(() => jest.advanceTimersByTime(6000));
      expect(attachments).toHaveLength(1);
      expect(
        screen.queryByRole('button', { name: '取消连播' })
      ).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('continues by the real episode identity after a source reorders its list', async () => {
    const source = { ...film('a'), episode_titles: ['EP03', '第1集', '第2集'] };
    details.set('a', source);
    mockRecords.mockResolvedValue({
      [generateStorageKey(source.source, source.id)]: record(source, 2, 100),
    });
    enter(source);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(source.episodes[2]);
    await ready(attachments[0], 1200);
    const art = mockArt.mock.results[0].value;
    playback.status = 'ended';
    act(() => {
      art.on.mock.calls.find(
        ([event]: [string]) => event === 'video:ended'
      )[1]();
      view.rerender(<PlaybackPageClient />);
    });
    expect(screen.getByText('本集已结束，下一集：EP03')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '立即播放下一集' }));
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(attachments[1].url).toBe(source.episodes[0]);
  });

  it('marks completion only on the real final episode ended event', async () => {
    const source = { ...film('a'), episode_titles: ['EP03', '第1集', '第2集'] };
    details.set('a', source);
    mockRecords.mockResolvedValue({
      [generateStorageKey(source.source, source.id)]: record(source, 3, 100),
    });
    enter(source);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 1200);
    expect(mockSave.mock.calls.some((call) => call[2].completed === true)).toBe(
      false
    );
    const art = mockArt.mock.results[0].value;
    playback.status = 'ended';
    act(() => {
      art.on.mock.calls.find(
        ([event]: [string]) => event === 'video:ended'
      )[1]();
      view.rerender(<PlaybackPageClient />);
    });
    expect(
      mockSave.mock.calls.some(
        (call) =>
          call[2].completed === true &&
          call[2].completed_episodes === 3 &&
          call[2].completion_source === 'ended'
      )
    ).toBe(true);
    expect(
      screen.queryByRole('button', { name: '立即播放下一集' })
    ).not.toBeInTheDocument();
  });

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
      await screen.findByText(/当前线路.*第 ?3 ?集/);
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

  it('waits for a slow authoritative history result instead of starting episode one after 1.5 seconds', async () => {
    jest.useFakeTimers();
    try {
      const original = film('a');
      const late = deferred<Awaited<ReturnType<typeof loadPlayRecord>>>();
      details.set('a', original);
      mockLoadRecord.mockReturnValue(late.promise);
      enter(original);
      render(<PlaybackPageClient />);
      await screen.findByText('正在读取观看记录，确认续播位置…');
      act(() => jest.advanceTimersByTime(2000));
      expect(attachments).toHaveLength(0);
      expect(mockSave).not.toHaveBeenCalled();
      expect(
        screen.getByRole('button', { name: /从.*开头播放/ })
      ).toBeInTheDocument();
      await act(async () =>
        late.resolve({ status: 'found', record: record(original, 3, 125) })
      );
      await waitFor(() => expect(attachments).toHaveLength(1));
      expect(attachments[0].url).toBe(original.episodes[2]);
      expect(attachments[0].options.startTime).toBe(125);
    } finally {
      cleanup();
      jest.useRealTimers();
    }
  });

  it.each([false, true])(
    'does not let late history overwrite an explicit decision to start from the beginning (conflict=%s)',
    async (conflict) => {
      jest.useFakeTimers();
      try {
        const original = film('a');
        const late = deferred<Awaited<ReturnType<typeof loadPlayRecord>>>();
        details.set('a', original);
        mockLoadRecord.mockReturnValue(late.promise);
        enter(original);
        render(<PlaybackPageClient />);
        await screen.findByText('正在读取观看记录，确认续播位置…');
        act(() => jest.advanceTimersByTime(1600));
        fireEvent.click(screen.getByRole('button', { name: /从.*开头播放/ }));
        await waitFor(() => expect(attachments).toHaveLength(1));
        expect(attachments[0].options.startTime).toBe(0);
        await ready(attachments[0], 0);
        await act(async () =>
          late.resolve(
            conflict
              ? {
                  status: 'conflict',
                  record: record(original, 3, 125),
                  localRecord: record(original, 2, 100),
                  message: '稍后返回的记录冲突',
                }
              : { status: 'found', record: record(original, 3, 125) }
          )
        );
        expect(attachments).toHaveLength(1);
        expect(attachments[0].url).toBe(original.episodes[0]);
        expect(
          screen.queryByText('稍后返回的记录冲突')
        ).not.toBeInTheDocument();
        expect(mockSave).toHaveBeenCalledWith(
          'a',
          'a-id',
          expect.objectContaining({ index: 1, play_time: 0 })
        );
      } finally {
        cleanup();
        jest.useRealTimers();
      }
    }
  );

  it('keeps a history error actionable and never treats it as an empty record', async () => {
    const original = film('a');
    details.set('a', original);
    mockLoadRecord.mockResolvedValueOnce({
      status: 'error',
      message: '记录服务暂时不可用',
    });
    enter(original);
    render(<PlaybackPageClient />);
    await screen.findByText('记录服务暂时不可用');
    expect(attachments).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重新读取观看记录' }));
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(original.episodes[0]);
  });

  it.each([
    { button: '按服务器记录继续', episode: 3, time: 200 },
    { button: '按本机位置继续', episode: 2, time: 100 },
  ])(
    'requires an explicit conflict choice before playback or saving ($button)',
    async ({ button, episode, time }) => {
      const original = film('a');
      details.set('a', original);
      mockLoadRecord.mockResolvedValue({
        status: 'conflict',
        record: { ...record(original, 3, 200), revision: 5 },
        localRecord: { ...record(original, 2, 100), revision: 1 },
        message: '服务器记录与本机未同步位置不同，请选择要继续的位置。',
      });
      enter(original);
      render(<PlaybackPageClient />);
      const dialog = await screen.findByRole('dialog', {
        name: '恢复观看进度',
      });
      expect(
        within(dialog).getByRole('heading', { name: '服务器记录' })
      ).toBeInTheDocument();
      expect(
        within(dialog).getByText('第3集 · 3:20', { exact: false })
      ).toBeInTheDocument();
      expect(
        within(dialog).getByRole('heading', { name: '本机未同步记录' })
      ).toBeInTheDocument();
      expect(
        within(dialog).getByText('第2集 · 1:40', { exact: false })
      ).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: button })).toHaveLength(1);
      expect(attachments).toHaveLength(0);
      expect(mockSave).not.toHaveBeenCalled();
      expect(mockSuccess).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: button }));
      await waitFor(() => expect(attachments).toHaveLength(1));
      expect(attachments[0].url).toBe(original.episodes[episode - 1]);
      expect(attachments[0].options.startTime).toBe(time);
      expect(mockSave).not.toHaveBeenCalled();
      await ready(attachments[0], time);
      expect(mockSave).toHaveBeenCalledWith(
        'a',
        'a-id',
        expect.objectContaining({
          index: episode,
          play_time: time,
          revision: 5,
        })
      );
    }
  );

  it('starts an explicit episode immediately, saves locally while its revision is unknown, then syncs the latest position', async () => {
    const original = film('a');
    const baseline = deferred<Awaited<ReturnType<typeof loadPlayRecord>>>();
    details.set('a', original);
    mockLoadRecord.mockReturnValue(baseline.promise);
    enter(original, 2);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].options.startTime).toBe(0);
    await ready(attachments[0], 40);
    expect(mockSave).toHaveBeenCalledWith(
      'a',
      'a-id',
      expect.objectContaining({ index: 2, play_time: 40, revision: undefined }),
      { localOnly: true }
    );
    attachments[0].video.currentTime = 55;
    await act(async () =>
      baseline.resolve({
        status: 'found',
        record: { ...record(original, 3, 500), revision: 7 },
      })
    );
    expect(attachments).toHaveLength(1);
    expect(attachments[0].video.currentTime).toBe(55);
    expect(mockSave).toHaveBeenLastCalledWith(
      'a',
      'a-id',
      expect.objectContaining({ index: 2, play_time: 55, revision: 7 })
    );
  });

  it('never guesses revision zero when the explicit action baseline lookup fails', async () => {
    const original = film('a');
    details.set('a', original);
    mockLoadRecord.mockResolvedValue({ status: 'error', message: 'offline' });
    enter(original, 2);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 40);
    expect(mockSave.mock.calls.length).toBeGreaterThan(0);
    expect(
      mockSave.mock.calls.every(
        ([, , saved, options]) =>
          saved.revision === undefined && options?.localOnly === true
      )
    ).toBe(true);
  });

  it('reads a switched source baseline independently and ignores a late baseline from the old generation', async () => {
    const original = film('a');
    const next = film('b');
    const oldBaseline = deferred<Awaited<ReturnType<typeof loadPlayRecord>>>();
    const nextBaseline = deferred<Awaited<ReturnType<typeof loadPlayRecord>>>();
    details.set('a', original);
    details.set('b', next);
    mockLoadRecord.mockImplementation((source) =>
      source === 'a' ? oldBaseline.promise : nextBaseline.promise
    );
    enter(original, 3);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 20);
    await deliverSources([next]);
    fireEvent.click(screen.getByRole('button', { name: '选择 b' }));
    await waitFor(() => expect(attachments).toHaveLength(2));
    await ready(attachments[1], 20);
    expect(mockSave).toHaveBeenCalledWith(
      'b',
      'b-id',
      expect.objectContaining({ play_time: 20, revision: undefined }),
      { localOnly: true }
    );
    attachments[1].video.currentTime = 35;
    await act(async () =>
      nextBaseline.resolve({
        status: 'found',
        record: { ...record(next, 1, 500), revision: 4 },
      })
    );
    await act(async () =>
      oldBaseline.resolve({
        status: 'found',
        record: { ...record(original, 3, 700), revision: 99 },
      })
    );
    expect(attachments).toHaveLength(2);
    expect(attachments[1].video.currentTime).toBe(35);
    const nextSaves = mockSave.mock.calls.filter(([source]) => source === 'b');
    expect(nextSaves[nextSaves.length - 1][2]).toMatchObject({
      index: 3,
      play_time: 35,
      revision: 4,
    });
    expect(nextSaves.some(([, , saved]) => saved.revision === 99)).toBe(false);
  });

  it('uses saved episode identity after reordering and asks before applying an unidentified legacy index', async () => {
    const original = film('a');
    const reordered = {
      ...original,
      episodes: [
        original.episodes[2],
        original.episodes[0],
        original.episodes[1],
      ],
      episode_titles: ['EP03', '第1集', '第2集'],
    };
    details.set('a', reordered);
    mockLoadRecord.mockResolvedValue({
      status: 'found',
      record: record(original, 3, 125),
    });
    enter(original);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(original.episodes[2]);
    expect(attachments[0].options.startTime).toBe(125);
    view.unmount();
    attachments = [];
    const legacy = record(original, 3, 125);
    delete legacy.episode_key;
    delete legacy.episode_title;
    delete legacy.episode_identity_version;
    mockLoadRecord.mockResolvedValue({ status: 'found', record: legacy });
    enter(original);
    render(<PlaybackPageClient />);
    await screen.findByRole('button', { name: '按记录位置继续' });
    expect(attachments).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '按记录位置继续' }));
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(reordered.episodes[2]);
    expect(attachments[0].options.startTime).toBe(125);
  });

  it('can select another source through the real panel when the saved episode is missing on the initial source', async () => {
    const RealSelector = jest.requireActual<
      typeof import('@/components/EpisodeSelector')
    >('@/components/EpisodeSelector').default;
    mockSelector.mockImplementation((props) => <RealSelector {...props} />);
    const short = film('a', 2);
    const complete = film('b', 3);
    details.set('a', short);
    details.set('b', complete);
    mockLoadRecord.mockResolvedValue({
      status: 'found',
      record: record(short, 3, 125),
    });
    enter(short);
    render(<PlaybackPageClient />);
    await screen.findByText(/当前线路无法确认/);
    await deliverSources([complete]);
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    const sourceButton = screen.getByRole('button', {
      name: '切换到 b 线路 的本集',
    });
    expect(sourceButton).not.toBeDisabled();
    fireEvent.click(sourceButton);
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(complete.episodes[2]);
    expect(attachments[0].options.startTime).toBe(125);
    expect(mockSuccess).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
    expect(
      detailRequests.find((request) => request.source === 'b')?.fresh
    ).toBe(true);
  });

  it('retains the return snapshot when refreshing the original source fails and retries that original target', async () => {
    const original = film('a');
    const candidate = film('b');
    details.set('a', original);
    details.set('b', candidate);
    enter(original, 3);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 125);
    await deliverSources([candidate]);
    fireEvent.click(screen.getByRole('button', { name: '选择 b' }));
    await waitFor(() => expect(attachments).toHaveLength(2));
    details.delete('a');
    fireEvent.click(screen.getAllByRole('button', { name: '返回原线路' })[0]);
    await screen.findByText('Unexpected detail request: a');
    expect(
      screen.getByRole('button', { name: '返回原线路' })
    ).toBeInTheDocument();
    details.set('a', original);
    fireEvent.click(screen.getByRole('button', { name: '重试当前线路' }));
    await waitFor(() => expect(attachments).toHaveLength(3));
    expect(attachments[2].url).toBe(original.episodes[2]);
    expect(attachments[2].options.startTime).toBe(125);
    await ready(attachments[2]);
    expect(
      screen.queryByRole('button', { name: '返回原线路' })
    ).not.toBeInTheDocument();
  });

  it('does not let automatic ended events cancel a user source preparation', async () => {
    const original = film('a');
    const candidate = film('b');
    const delayedDetail = deferred<SearchResult>();
    details.set('a', original);
    details.set('b', delayedDetail.promise);
    enter(original, 1);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 1199);
    await deliverSources([candidate]);
    fireEvent.click(screen.getByRole('button', { name: '选择 b' }));
    await waitFor(() =>
      expect(detailRequests.some((request) => request.source === 'b')).toBe(
        true
      )
    );
    const art = mockArt.mock.results[0].value;
    const ended = art.on.mock.calls.find(
      ([event]: [string]) => event === 'video:ended'
    )?.[1];
    act(() => ended());
    expect(
      detailRequests.filter((request) => request.source === 'a')
    ).toHaveLength(1);
    expect(
      detailRequests.find((request) => request.source === 'b')?.signal?.aborted
    ).toBe(false);
    await act(async () => delayedDetail.resolve(candidate));
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(attachments[1].url).toBe(candidate.episodes[0]);
  });

  it('handles same-component URL navigation while ignoring its own successful URL synchronization', async () => {
    const original = film('a');
    const next = film('b');
    details.set('a', original);
    details.set('b', next);
    enter(original, 1);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 25);
    const oldReady = attachments[0].options.onReady;
    view.rerender(<PlaybackPageClient />);
    expect(attachments).toHaveLength(1);
    enter(next, 2);
    view.rerender(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(streams[0].signal.aborted).toBe(true);
    expect(attachments[0].detach).toHaveBeenCalled();
    expect(attachments[1].url).toBe(next.episodes[1]);
    await act(async () => oldReady?.());
    expect(new URL(window.location.href).searchParams.get('source')).toBe('b');
    await ready(attachments[1], 10);
    view.rerender(<PlaybackPageClient />);
    expect(attachments).toHaveLength(2);
    expect(detailRequests).toHaveLength(2);
  });

  it('rejects a late ready callback once the browser URL already belongs to another navigation', async () => {
    const original = film('a');
    const next = film('b');
    details.set('a', original);
    details.set('b', next);
    enter(original, 1);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    enter(next, 2);
    await act(async () => attachments[0].options.onReady?.());
    expect(new URL(window.location.href).searchParams.get('source')).toBe('b');
    expect(mockSuccess).not.toHaveBeenCalled();
    view.rerender(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(attachments[1].url).toBe(next.episodes[1]);
  });

  it.each([false, true])(
    'honors explicit source intent and aggregate recent-source preference (aggregate=%s)',
    async (aggregate) => {
      const first = film('a');
      const remembered = film('b');
      details.set('a', first);
      details.set('b', remembered);
      jest
        .requireActual<typeof import('@/lib/player/source-selection')>(
          '@/lib/player/source-selection'
        )
        .recordSuccessfulSource({ ...remembered, episodeNumber: 3 });
      mockRecords.mockResolvedValue({
        [generateStorageKey(first.source, first.id)]: record(first),
        [generateStorageKey(remembered.source, remembered.id)]:
          record(remembered),
      });
      enter(first);
      if (aggregate)
        window.history.replaceState(
          null,
          '',
          `${window.location.href}&prefer=true`
        );
      render(<PlaybackPageClient />);
      await waitFor(() => expect(attachments).toHaveLength(1));
      expect(attachments[0].url).toBe(
        (aggregate ? remembered : first).episodes[2]
      );
      expect(detailRequests[0].source).toBe(aggregate ? 'b' : 'a');
    }
  );
});

describe('source lifecycle and alternate playback groups', () => {
  it('waits for explicit consent on paused direct entry, then keeps episode changes within the same visit', async () => {
    const source: SearchResult = { ...film('a'), source_state: 'paused' };
    details.set('a', source);
    enter(source, 1);
    window.history.replaceState(
      null,
      '',
      `/play?source=a&id=${source.id}&episode=1`
    );
    render(<PlaybackPageClient />);
    await screen.findByText(
      '这条线路已暂停推荐。你可以继续尝试，或选择其他线路。'
    );
    expect(attachments).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockSearch).toHaveBeenCalledWith(
      source.title,
      expect.any(AbortSignal),
      expect.any(Function)
    );
    fireEvent.click(screen.getByRole('button', { name: '继续此线路' }));
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 50);
    const requestsBeforeEpisodeChange = detailRequests.length;
    fireEvent.click(screen.getByRole('button', { name: '播放第 2 集' }));
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(attachments[1].url).toBe(source.episodes[1]);
    expect(detailRequests).toHaveLength(requestsBeforeEpisodeChange);
    expect(
      screen.queryByRole('button', { name: '继续此线路' })
    ).not.toBeInTheDocument();
  });

  it('does not interrupt a committed visit when its source becomes paused before the next episode', async () => {
    const source = film('a');
    details.set('a', source);
    enter(source, 1);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 100);
    details.set('a', { ...source, source_state: 'paused' });
    fireEvent.click(screen.getByRole('button', { name: '播放第 2 集' }));
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(attachments[1].url).toBe(source.episodes[1]);
    expect(
      screen.queryByRole('button', { name: '继续此线路' })
    ).not.toBeInTheDocument();
  });

  it('keeps archived-entry history and requires choosing another source instead of autoplaying an unrelated fallback', async () => {
    const original = film('a');
    const alternative = film('b');
    details.set('b', alternative);
    mockRecords.mockResolvedValue({
      [generateStorageKey('a', original.id)]: record(original, 3, 125),
    });
    const fetchDetail = global.fetch;
    global.fetch = jest.fn(async (input, options) => {
      if (
        new URL(String(input), window.location.origin).searchParams.get(
          'source'
        ) === 'a'
      )
        return {
          ok: false,
          status: 410,
          json: async () => ({ code: 'SOURCE_ARCHIVED' }),
        } as Response;
      return fetchDetail(input, options);
    });
    enter(original);
    window.history.replaceState(null, '', `/play?source=a&id=${original.id}`);
    render(<PlaybackPageClient />);
    await screen.findByText(/已保留第3集 · 2:05/);
    await deliverSources([alternative]);
    expect(attachments).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '选择 b' }));
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe(alternative.episodes[2]);
    expect(attachments[0].options.startTime).toBe(125);
  });

  it('switches to another cached episode immediately even if the source is archived upstream', async () => {
    const original = film('a');
    details.set('a', original);
    enter(original, 1);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 180);
    const destroyCount = jest.mocked(playback.destroy).mock.calls.length;
    global.fetch = jest.fn(
      async () =>
        ({
          ok: false,
          status: 410,
          json: async () => ({ code: 'SOURCE_ARCHIVED' }),
        } as Response)
    );
    fireEvent.click(screen.getByRole('button', { name: '播放第 2 集' }));
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(attachments[1].url).toBe(original.episodes[1]);
    expect(attachments[1].options.startTime).toBe(0);
    expect(detailRequests).toHaveLength(1);
    expect(attachments[0].detach).toHaveBeenCalled();
    expect(playback.destroy).toHaveBeenCalledTimes(destroyCount);
    expect(mockSave).toHaveBeenCalledWith(
      'a',
      original.id,
      expect.objectContaining({ play_time: 180 })
    );
  });

  it('restores the saved group instead of the current default after upstream groups and episodes reorder', async () => {
    const source: SearchResult = {
      ...film('a'),
      ...parsePlaySources(
        '第1集$https://a.example/1.m3u8#第2集$https://a.example/2.m3u8#第3集$https://a.example/3.m3u8$$$第2集$https://b.example/2.m3u8?fresh#第1集$https://b.example/1.m3u8',
        '主线$$$备用'
      ),
    };
    const group = source.play_groups?.find((entry) => entry.name === '备用');
    details.set('a', source);
    mockRecords.mockResolvedValue({
      [generateStorageKey('a', source.id)]: {
        ...record(source, 2, 99),
        play_group_id: group?.id,
        play_source: '备用',
      },
    });
    enter(source);
    render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe('https://b.example/2.m3u8?fresh');
    expect(attachments[0].options.startTime).toBe(99);
    await ready(attachments[0]);
    expect(mockSave).toHaveBeenCalledWith(
      'a',
      source.id,
      expect.objectContaining({
        play_group_id: group?.id,
        index: 1,
        episode_key: 'episode:2',
      })
    );
  });

  it('keeps the original group return snapshot until a same-site alternative has succeeded', async () => {
    const source: SearchResult = {
      ...film('a'),
      ...parsePlaySources(
        '第1集$https://a.example/1.m3u8$$$第1集$https://b.example/1.m3u8',
        '主线$$$备用'
      ),
    };
    details.set('a', source);
    enter(source, 1);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 120);
    fireEvent.click(screen.getByRole('button', { name: '切换组 备用' }));
    await waitFor(() => expect(attachments).toHaveLength(2));
    expect(attachments[1].url).toBe('https://b.example/1.m3u8');
    expect(attachments[1].options.startTime).toBe(120);
    await ready(attachments[1], 140);
    view.rerender(<PlaybackPageClient />);
    const back = screen.getAllByRole('button', { name: /返回原线路/ })[0];
    fireEvent.click(back);
    await waitFor(() => expect(attachments).toHaveLength(3));
    expect(attachments[2].url).toBe('https://a.example/1.m3u8');
    expect(attachments[2].options.startTime).toBe(120);
  });
});

describe('unavailable recorded playback groups', () => {
  it('never retries into the default group silently and lets the viewer explicitly choose the remaining group', async () => {
    const source: SearchResult = {
      ...film('a'),
      ...parsePlaySources(
        '第1集$https://a.example/1.m3u8#第2集$https://a.example/2.m3u8',
        '当前组'
      ),
    };
    details.set('a', source);
    mockRecords.mockResolvedValue({
      [generateStorageKey('a', source.id)]: {
        ...record(source, 2, 77),
        play_group_id: 'name:removed',
        play_source: '旧组',
      },
    });
    enter(source);
    render(<PlaybackPageClient />);
    await screen.findByText(
      '记录中的播放组已不可用。集数和进度尚未更改，请选择同站备用线路或其他来源。'
    );
    expect(attachments).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重试当前线路' }));
    await screen.findAllByText(
      '所选播放组已不可用。当前集数和进度已保留，请选择同站备用线路或其他来源。'
    );
    expect(attachments).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '切换组 当前组' }));
    await waitFor(() => expect(attachments).toHaveLength(1));
    expect(attachments[0].url).toBe('https://a.example/2.m3u8');
    expect(attachments[0].options.startTime).toBe(77);
  });
});

describe('temporary long-press acceleration', () => {
  async function playingPage(rate = 1.5) {
    const source = film('a');
    details.set('a', source);
    enter(source, 1);
    const view = render(<PlaybackPageClient />);
    await waitFor(() => expect(attachments).toHaveLength(1));
    await ready(attachments[0], 120);
    view.rerender(<PlaybackPageClient />);
    const art = mockArt.mock.results[0].value;
    const video = attachments[0].video;
    video.playbackRate = rate;
    jest.mocked(playback.getPlaybackIntent).mockImplementation(() => ({
      paused: intentPaused,
      playbackRate: video.playbackRate,
    }));
    mockSetPreferences.mockClear();
    return { source, view, art, video };
  }

  function startHold(video: HTMLVideoElement) {
    fireEvent.touchStart(video, {
      touches: [{ identifier: 7, clientX: 280, clientY: 100, target: video }],
    });
    act(() => jest.advanceTimersByTime(500));
  }

  function emitRateChange(art: ReturnType<typeof mockArt>) {
    act(() => {
      for (const [event, listener] of art.on.mock.calls) {
        if (event === 'video:ratechange') listener();
      }
    });
  }

  it('shows one acceleration hint and restores the exact regular speed without saving the temporary rate', async () => {
    const { art, video } = await playingPage();
    art.controls.show = false;
    jest.useFakeTimers();
    try {
      fireEvent.touchStart(video, {
        touches: [{ identifier: 7, clientX: 280, clientY: 100, target: video }],
      });
      act(() => jest.advanceTimersByTime(499));
      expect(video.playbackRate).toBe(1.5);
      expect(
        screen.queryByRole('status', { name: '临时加速' })
      ).not.toBeInTheDocument();
      act(() => jest.advanceTimersByTime(1));
      expect(video.playbackRate).toBe(2);
      expect(screen.getAllByRole('status', { name: '临时加速' })).toHaveLength(
        1
      );
      expect(
        screen.getByRole('status', { name: '临时加速' })
      ).toHaveTextContent('2× 加速中');
      expect(screen.queryByText('2× 快进')).not.toBeInTheDocument();
      expect(art.controls.show).toBe(false);
      emitRateChange(art);
      expect(mockSetPreferences).not.toHaveBeenCalledWith({ rate: 2 });

      fireEvent.touchEnd(video, { touches: [] });
      expect(video.playbackRate).toBe(1.5);
      expect(
        screen.queryByRole('status', { name: '临时加速' })
      ).not.toBeInTheDocument();
      emitRateChange(art);
      expect(mockSetPreferences).not.toHaveBeenCalledWith({ rate: 2 });
      expect(art.controls.show).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a regular speed above the configured hold rate and shows the actual speed', async () => {
    localStorage.setItem('longPressSeekSpeed', '2');
    const { video } = await playingPage(3);
    jest.useFakeTimers();
    try {
      startHold(video);
      expect(video.playbackRate).toBe(3);
      expect(
        screen.getByRole('status', { name: '临时加速' })
      ).toHaveTextContent('3× 加速中');
      fireEvent.touchEnd(video, { touches: [] });
      expect(video.playbackRate).toBe(3);
      expect(
        screen.queryByRole('status', { name: '临时加速' })
      ).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['touchcancel', 'pointercancel', 'pagehide', 'visibilitychange'])(
    'restores regular speed and clears feedback after %s interrupts an active hold',
    async (event) => {
      const { video } = await playingPage();
      const visibility = Object.getOwnPropertyDescriptor(
        document,
        'visibilityState'
      );
      const hidden = Object.getOwnPropertyDescriptor(document, 'hidden');
      jest.useFakeTimers();
      try {
        startHold(video);
        expect(video.playbackRate).toBe(2);
        if (event === 'touchcancel') fireEvent.touchCancel(video);
        else if (event === 'pointercancel') fireEvent.pointerCancel(video);
        else if (event === 'pagehide') fireEvent(window, new Event('pagehide'));
        else {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'hidden',
          });
          Object.defineProperty(document, 'hidden', {
            configurable: true,
            value: true,
          });
          fireEvent(document, new Event('visibilitychange'));
        }
        expect(video.playbackRate).toBe(1.5);
        expect(
          screen.queryByRole('status', { name: '临时加速' })
        ).not.toBeInTheDocument();
        act(() => jest.advanceTimersByTime(1000));
        expect(video.playbackRate).toBe(1.5);
      } finally {
        if (visibility)
          Object.defineProperty(document, 'visibilityState', visibility);
        else Reflect.deleteProperty(document, 'visibilityState');
        if (hidden) Object.defineProperty(document, 'hidden', hidden);
        else Reflect.deleteProperty(document, 'hidden');
        jest.useRealTimers();
      }
    }
  );

  it('cancels a pending hold when the page leaves before the activation delay', async () => {
    const { video } = await playingPage();
    jest.useFakeTimers();
    try {
      fireEvent.touchStart(video, {
        touches: [{ identifier: 7, clientX: 280, clientY: 100, target: video }],
      });
      act(() => jest.advanceTimersByTime(200));
      fireEvent(window, new Event('pagehide'));
      act(() => jest.advanceTimersByTime(1000));
      expect(video.playbackRate).toBe(1.5);
      expect(
        screen.queryByRole('status', { name: '临时加速' })
      ).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the regular speed when selecting another episode during a hold and ignores its late release', async () => {
    const { source, video } = await playingPage();
    jest.useFakeTimers();
    try {
      startHold(video);
      expect(video.playbackRate).toBe(2);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '播放第 2 集' }));
      });
      expect(attachments).toHaveLength(2);
      expect(attachments[1].url).toBe(source.episodes[1]);
      expect(attachments[1].options.playbackRate).toBe(1.5);
      expect(
        screen.queryByRole('status', { name: '临时加速' })
      ).not.toBeInTheDocument();
      // A delayed release belongs to the previous gesture, even when the next
      // session reuses the same media element and chooses a different rate.
      video.playbackRate = 1.25;
      fireEvent.touchEnd(video, { touches: [] });
      act(() => jest.advanceTimersByTime(1000));
      expect(video.playbackRate).toBe(1.25);
    } finally {
      jest.useRealTimers();
    }
  });

  it('consumes the release click while keeping keyboard activation and a new short tap working', async () => {
    const { art, video } = await playingPage();
    const onVideoClick = jest.fn();
    art.template.$player.addEventListener('click', onVideoClick);
    jest.useFakeTimers();
    try {
      startHold(video);
      fireEvent.touchEnd(video, { touches: [] });
      // Keyboard activation is not a synthetic touch compatibility click.
      fireEvent.click(video, { detail: 0 });
      expect(onVideoClick).toHaveBeenCalledTimes(1);
      fireEvent.click(video, { detail: 1 });
      expect(onVideoClick).toHaveBeenCalledTimes(1);

      startHold(video);
      fireEvent.touchEnd(video, { touches: [] });
      fireEvent.touchStart(video, {
        touches: [{ identifier: 8, clientX: 280, clientY: 100, target: video }],
      });
      act(() => jest.advanceTimersByTime(100));
      fireEvent.touchEnd(video, { touches: [] });
      fireEvent.click(video, { detail: 1 });
      expect(onVideoClick).toHaveBeenCalledTimes(2);
      expect(video.playbackRate).toBe(1.5);
    } finally {
      art.template.$player.removeEventListener('click', onVideoClick);
      jest.useRealTimers();
    }
  });

  it('ends acceleration when a second finger is added and does not restart until a new gesture', async () => {
    const { video } = await playingPage();
    jest.useFakeTimers();
    try {
      startHold(video);
      expect(video.playbackRate).toBe(2);
      fireEvent.touchStart(video, {
        touches: [
          { identifier: 7, clientX: 280, clientY: 100, target: video },
          { identifier: 8, clientX: 300, clientY: 120, target: video },
        ],
      });
      expect(video.playbackRate).toBe(1.5);
      expect(
        screen.queryByRole('status', { name: '临时加速' })
      ).not.toBeInTheDocument();
      act(() => jest.advanceTimersByTime(1000));
      expect(video.playbackRate).toBe(1.5);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not focus the player for touch input but still focuses it for a mouse', async () => {
    const { art, video } = await playingPage();
    const focus = jest.spyOn(art.template.$player, 'focus');
    try {
      for (const pointerType of ['touch', 'mouse']) {
        const event = new Event('pointerdown', { bubbles: true });
        Object.defineProperty(event, 'pointerType', { value: pointerType });
        fireEvent(video, event);
        expect(focus).toHaveBeenCalledTimes(pointerType === 'touch' ? 0 : 1);
      }
    } finally {
      focus.mockRestore();
    }
  });
});
