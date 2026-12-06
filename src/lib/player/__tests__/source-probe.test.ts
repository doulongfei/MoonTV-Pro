import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { parsePlaySources } from '@/lib/play-source';
import type { SearchResult } from '@/lib/types';

jest.mock('@/lib/player/probe', () => ({
  ...(jest.requireActual('@/lib/player/probe') as Record<string, unknown>),
  probePlaybackUrl: jest.fn(),
}));

const mockProbe = jest.mocked(
  (
    jest.requireMock(
      '@/lib/player/probe'
    ) as typeof import('@/lib/player/probe')
  ).probePlaybackUrl
);
const { probeFreshSourceEpisode } = jest.requireActual(
  '../source-probe'
) as typeof import('../source-probe');
const originalFetch = global.fetch;
const source: SearchResult = {
  source: 'candidate',
  id: '1',
  title: '测试剧',
  source_name: '候选线路',
  year: '2026',
  poster: '',
  episodes: ['old-1', 'old-2', 'old-3'],
  episode_titles: ['第1集', '第2集', '第3集'],
};
const fresh: SearchResult = {
  ...source,
  episodes: ['fresh-3', 'fresh-1', 'fresh-2'],
  episode_titles: ['EP03', '第1集', '第2集'],
};
const result = {
  checkedAt: 100,
  quality: '720p',
  manifestLoadMs: 10,
  throughputBytesPerSecond: 1000,
  segmentDownloadMs: 100,
  segmentDurationSeconds: 6,
};

describe('fresh current-episode detection', () => {
  beforeEach(() => {
    mockProbe.mockReset();
    mockProbe.mockResolvedValue(result);
    global.fetch = jest.fn(
      async () =>
        ({
          ok: true,
          json: async () => fresh,
        } as Response)
    );
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('refreshes the candidate and probes the same episode after its position changes', async () => {
    const onDetail = jest.fn();
    const checked = await probeFreshSourceEpisode({
      source,
      current: source,
      currentIndex: 2,
      signal: new AbortController().signal,
      onDetail,
    });
    const [url, options] = jest.mocked(global.fetch).mock.calls[0];
    expect(String(url)).toContain('fresh=1');
    expect(options?.cache).toBe('no-store');
    expect(mockProbe.mock.calls[0][0]).toBe('fresh-3');
    expect(onDetail).toHaveBeenCalledWith(fresh, 0);
    expect(checked).toEqual({
      detail: fresh,
      episodeIndex: 0,
      url: 'fresh-3',
      result,
    });
  });

  it('does not fall back to a stale URL when fresh detail is unavailable', async () => {
    global.fetch = jest.fn(
      async () => ({ ok: false, status: 503 } as Response)
    );
    await expect(
      probeFreshSourceEpisode({
        source,
        current: source,
        currentIndex: 2,
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({
      code: 'network',
      message: expect.stringContaining('尚未检测视频'),
    });
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('refreshes the selected group independently from the response default and never substitutes a missing group', async () => {
    const grouped = {
      ...source,
      ...parsePlaySources(
        '第1集$https://a.example/old.m3u8$$$第1集$https://b.example/old.m3u8',
        'A$$$B'
      ),
    };
    const renewed = {
      ...source,
      ...parsePlaySources(
        '第1集$https://b.example/new.m3u8#第2集$https://b.example/2.m3u8$$$第1集$https://a.example/new.m3u8',
        'B$$$A'
      ),
    };
    global.fetch = jest.fn(
      async () => ({ ok: true, json: async () => renewed } as Response)
    );
    const checked = await probeFreshSourceEpisode({
      source: grouped,
      current: grouped,
      currentIndex: 0,
      signal: new AbortController().signal,
    });
    expect(checked.url).toBe('https://a.example/new.m3u8');
    expect(checked.detail.play_group_id).toBe(grouped.play_group_id);
    mockProbe.mockClear();
    global.fetch = jest.fn(
      async () =>
        ({
          ok: true,
          json: async () => ({
            ...source,
            ...parsePlaySources('第1集$https://b.example/only.m3u8', 'B'),
          }),
        } as Response)
    );
    await expect(
      probeFreshSourceEpisode({
        source: grouped,
        current: grouped,
        currentIndex: 0,
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({
      code: 'media',
      message: expect.stringContaining('播放组已不可用'),
    });
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('does not probe episode one or a positional substitute after the fresh detail loses the requested episode', async () => {
    const incomplete = {
      ...source,
      episodes: ['only-first'],
      episode_titles: ['第1集'],
    };
    global.fetch = jest.fn(
      async () => ({ ok: true, json: async () => incomplete } as Response)
    );
    const onDetail = jest.fn();
    await expect(
      probeFreshSourceEpisode({
        source,
        current: source,
        currentIndex: 2,
        signal: new AbortController().signal,
        onDetail,
      })
    ).rejects.toMatchObject({
      code: 'media',
      message: expect.stringContaining('无法确认本集'),
    });
    expect(onDetail).toHaveBeenCalledWith(incomplete, null);
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('lets a newer panel action cancel an older detail request, including an ignored abort with a late response', async () => {
    let finishOld: (response: Response) => void = () => undefined;
    const fetcher = jest.fn(
      async () => ({ ok: true, json: async () => fresh } as Response)
    );
    fetcher.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finishOld = resolve;
        })
    );
    global.fetch = fetcher;
    const onOldDetail = jest.fn();
    const oldRequest = probeFreshSourceEpisode({
      source,
      current: source,
      currentIndex: 0,
      signal: new AbortController().signal,
      onDetail: onOldDetail,
    });
    const oldSignal = jest.mocked(global.fetch).mock.calls[0][1]?.signal;
    const latest = await probeFreshSourceEpisode({
      source,
      current: source,
      currentIndex: 2,
      signal: new AbortController().signal,
    });
    expect(oldSignal?.aborted).toBe(true);
    finishOld({ ok: true, json: async () => source } as Response);
    await expect(oldRequest).rejects.toMatchObject({ code: 'aborted' });
    expect(onOldDetail).not.toHaveBeenCalled();
    expect(mockProbe).toHaveBeenCalledTimes(1);
    expect(latest.url).toBe('fresh-3');
  });

  it('keeps the detail deadline through the response body and never starts media after a timeout', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(
      async (_url, options) =>
        ({
          ok: true,
          json: () =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener(
                'abort',
                () => reject(new Error('aborted')),
                { once: true }
              );
            }),
        } as Response)
    );
    const pending = probeFreshSourceEpisode({
      source,
      current: source,
      currentIndex: 2,
      signal: new AbortController().signal,
    });
    const assertion = expect(pending).rejects.toMatchObject({
      code: 'timeout',
      message: expect.stringContaining('刷新播放地址超时'),
    });
    await Promise.resolve();
    jest.advanceTimersByTime(15000);
    await assertion;
    expect(mockProbe).not.toHaveBeenCalled();
  });
});
