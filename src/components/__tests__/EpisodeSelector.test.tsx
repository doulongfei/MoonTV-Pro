import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

import { parsePlaySources } from '@/lib/play-source';
import {
  type SourceProbeObservation,
  sourceObservationKey,
} from '@/lib/player/source-observations';
import type { SearchResult } from '@/lib/types';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));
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
const EpisodeSelector = (
  jest.requireActual(
    '../EpisodeSelector'
  ) as typeof import('../EpisodeSelector')
).default;
const current: SearchResult = {
  source: 'current',
  id: '1',
  title: '测试剧',
  year: '2026',
  poster: '',
  source_name: '当前源',
  episodes: [
    'https://current.example/1.m3u8',
    'https://current.example/2.m3u8',
    'https://current.example/3.m3u8',
  ],
};
const alternative: SearchResult = {
  ...current,
  source: 'alternative',
  id: '2',
  source_name: '备用源',
  episodes: [
    'https://alternative.example/1.m3u8',
    'https://alternative.example/2.m3u8',
    'https://alternative.example/3.m3u8',
  ],
};
const originalFetch = global.fetch;

describe('explicit current-episode source detection', () => {
  beforeEach(() => {
    global.fetch = jest.fn(
      async () =>
        ({
          ok: true,
          json: async () => alternative,
        } as Response)
    );
    mockProbe.mockReset();
    mockProbe.mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true }
          );
        })
    );
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('does not probe when opened and detects only the explicitly selected current episode', async () => {
    const candidates = [current, alternative];
    const view = render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        availableSources={candidates}
        currentSource='current'
        currentId='1'
        onSourceChange={jest.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    expect(mockProbe).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /刷新检测失败/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '检测 备用源 的本集' }));
    await waitFor(() => expect(mockProbe).toHaveBeenCalledTimes(1));
    expect(String(jest.mocked(global.fetch).mock.calls[0][0])).toContain(
      'fresh=1'
    );
    expect(mockProbe.mock.calls[0][0]).toBe(
      'https://alternative.example/3.m3u8'
    );
    expect(candidates).toEqual([current, alternative]);
    const signal = mockProbe.mock.calls[0][1]?.signal;
    await act(async () => view.unmount());
    expect(signal?.aborted).toBe(true);
  });

  it('cancels detection when leaving the panel and when the episode changes', async () => {
    const view = render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        availableSources={[current, alternative]}
        currentSource='current'
        currentId='1'
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    fireEvent.click(screen.getByRole('button', { name: '检测 备用源 的本集' }));
    await waitFor(() => expect(mockProbe).toHaveBeenCalledTimes(1));
    const firstSignal = mockProbe.mock.calls[0][1]?.signal;
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: '选集' }))
    );
    expect(firstSignal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    fireEvent.click(screen.getByRole('button', { name: '检测 备用源 的本集' }));
    await waitFor(() => expect(mockProbe).toHaveBeenCalledTimes(2));
    const nextSignal = mockProbe.mock.calls[1][1]?.signal;
    await act(async () =>
      view.rerender(
        <EpisodeSelector
          totalEpisodes={3}
          value={2}
          availableSources={[current, alternative]}
          currentSource='current'
          currentId='1'
        />
      )
    );
    expect(nextSignal?.aborted).toBe(true);
  });

  it('does not offer a probe or source change when the requested episode is absent', () => {
    render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        availableSources={[
          current,
          { ...alternative, episodes: alternative.episodes.slice(0, 1) },
        ]}
        currentSource='current'
        currentId='1'
        onSourceChange={jest.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    expect(
      (
        screen.getByRole('button', {
          name: '切换到 备用源 的本集',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      screen.queryByRole('button', { name: '检测 备用源 的本集' })
    ).toBeNull();
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('keeps the zero-based episode callback and focuses the source control on explicit request', () => {
    const onChange = jest.fn();
    const view = render(
      <EpisodeSelector
        totalEpisodes={3}
        value={1}
        onChange={onChange}
        openSourcesSignal={0}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '第 3 集' }));
    expect(onChange).toHaveBeenCalledWith(2);
    view.rerender(
      <EpisodeSelector
        totalEpisodes={3}
        value={1}
        onChange={onChange}
        openSourcesSignal={1}
      />
    );
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '换源' })
    );
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('shows returned candidates while other sources are loading or have failed', () => {
    const view = render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        availableSources={[current, alternative]}
        currentSource='current'
        currentId='1'
        onSourceChange={jest.fn()}
        sourceSearchLoading
        openSourcesSignal={1}
      />
    );
    expect(
      (
        screen.getByRole('button', {
          name: '切换到 备用源 的本集',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
    expect(
      screen.getByRole('button', { name: '检测 备用源 的本集' })
    ).not.toBeNull();
    view.rerender(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        availableSources={[current, alternative]}
        currentSource='current'
        currentId='1'
        onSourceChange={jest.fn()}
        sourceSearchError='部分线路暂时不可用'
        openSourcesSignal={1}
      />
    );
    expect(
      (
        screen.getByRole('button', {
          name: '切换到 备用源 的本集',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('offers a real target episode even when the pending current source no longer has it', () => {
    const onSourceChange = jest.fn();
    render(
      <EpisodeSelector
        totalEpisodes={2}
        value={3}
        currentVideo={{ ...current, episodes: current.episodes.slice(0, 2) }}
        currentSource={current.source}
        currentId={current.id}
        currentState='pending'
        availableSources={[current, alternative]}
        onSourceChange={onSourceChange}
        openSourcesSignal={1}
      />
    );
    expect(
      screen.getByRole('button', { name: '待播放线路：当前源' })
    ).not.toBeNull();
    const choice = screen.getByRole('button', { name: '切换到 备用源 的本集' });
    expect((choice as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(choice);
    expect(onSourceChange).toHaveBeenCalledWith(
      alternative.source,
      alternative.id,
      alternative.title
    );
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('labels an uncommitted selection as an attempt rather than the current playing source', () => {
    render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        currentVideo={current}
        currentSource={current.source}
        currentId={current.id}
        currentState='attempting'
        availableSources={[current]}
        openSourcesSignal={1}
      />
    );
    expect(
      screen.getByRole('button', { name: '正在尝试：当前源' })
    ).not.toBeNull();
    expect(screen.queryByText('当前线路')).toBeNull();
  });

  it('uses the first resolved metadata to default to episodes without overriding a manual source choice', () => {
    const view = render(<EpisodeSelector totalEpisodes={0} />);
    view.rerender(<EpisodeSelector totalEpisodes={3} currentVideo={current} />);
    expect(
      screen.getByRole('button', { name: '选集' }).getAttribute('aria-pressed')
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    view.rerender(
      <EpisodeSelector
        totalEpisodes={4}
        currentVideo={{ ...current, episodes: [...current.episodes, 'fourth'] }}
      />
    );
    expect(
      screen.getByRole('button', { name: '换源' }).getAttribute('aria-pressed')
    ).toBe('true');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('renders real episode labels in natural order while keeping callbacks tied to original indices', () => {
    const onChange = jest.fn();
    const reordered = {
      ...current,
      episode_titles: ['EP03', '第1集', '第2集'],
    };
    render(
      <EpisodeSelector
        totalEpisodes={3}
        value={1}
        currentVideo={reordered}
        onChange={onChange}
      />
    );
    const labels = screen
      .getAllByRole('button')
      .filter((button) =>
        ['EP03', '第1集', '第2集'].includes(button.textContent || '')
      );
    expect(labels.map((button) => button.textContent)).toEqual([
      '第1集',
      '第2集',
      'EP03',
    ]);
    expect(
      screen.getByRole('button', { name: 'EP03' }).getAttribute('aria-pressed')
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '第1集' }));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it('marks a failed current source as terminal instead of an ongoing green attempt', () => {
    render(
      <EpisodeSelector
        totalEpisodes={3}
        currentVideo={current}
        currentSource={current.source}
        currentId={current.id}
        currentState='failed'
        availableSources={[current]}
        activeTab='sources'
      />
    );
    const card = screen.getByRole('button', {
      name: '本集播放失败：当前源',
    }).parentElement;
    expect(card?.className).toContain('border-red-500');
    expect(card?.className).not.toContain('bg-green-500');
    expect(screen.queryByText('正在尝试')).toBeNull();
  });

  it('uses the attached current URL version for health even if a late search result contains an old address', () => {
    const attached = {
      ...current,
      episodes: [
        ...current.episodes.slice(0, 2),
        'https://current.example/3?token=fresh',
      ],
    };
    const key = sourceObservationKey(attached, 2);
    if (!key) throw new Error('expected a current observation key');
    render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        currentVideo={attached}
        currentSource={current.source}
        currentId={current.id}
        currentState='failed'
        availableSources={[current, alternative]}
        activeTab='sources'
        sourceHealth={
          new Map([
            [
              key,
              {
                status: 'failed',
                checkedAt: 1800000000000,
                message: '本次视频请求已终止',
                episodeNumber: 3,
              },
            ],
          ])
        }
      />
    );
    expect(screen.getByText('本次视频请求已终止')).not.toBeNull();
    expect(screen.queryByText('正在尝试')).toBeNull();
  });

  it('filters compact duplicate-name candidates without losing source identity or mutating their order', () => {
    const duplicate = {
      ...alternative,
      id: '3',
      source: 'second',
      source_name: alternative.source_name,
      play_source: '国语版',
    };
    const missing = {
      ...alternative,
      id: '4',
      source: 'short',
      source_name: '缺集线路',
      episodes: alternative.episodes.slice(0, 1),
    };
    const candidates = [current, alternative, duplicate, missing];
    const onSourceChange = jest.fn();
    render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        currentVideo={current}
        currentSource={current.source}
        currentId={current.id}
        availableSources={candidates}
        activeTab='sources'
        onSourceChange={onSourceChange}
      />
    );
    expect(screen.queryByRole('img')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: '仅显示有本集' }));
    expect(
      screen.queryByRole('button', { name: '切换到 缺集线路 的本集' })
    ).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: '筛选线路' }), {
      target: { value: '国语' },
    });
    const choice = screen.getByRole('button', {
      name: '切换到 备用源（候选 2） 的本集',
    });
    fireEvent.click(choice);
    expect(onSourceChange).toHaveBeenCalledWith('second', '3', duplicate.title);
    expect(candidates.map((candidate) => candidate.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('refreshes the requested episode before detection and makes its result reusable after the panel reopens', async () => {
    const currentLabeled = {
      ...current,
      episode_titles: ['第1集', '第2集', '第3集'],
    };
    const fresh = {
      ...alternative,
      episodes: [
        'https://fresh.example/3',
        'https://fresh.example/1',
        'https://fresh.example/2',
      ],
      episode_titles: ['EP03', '第1集', '第2集'],
    };
    global.fetch = jest.fn(
      async () => ({ ok: true, json: async () => fresh } as Response)
    );
    mockProbe.mockResolvedValue({
      checkedAt: 1800000000000,
      quality: '1080p',
      manifestLoadMs: 20,
      throughputBytesPerSecond: 1000,
      segmentDownloadMs: 100,
      segmentDurationSeconds: 6,
    });
    const shared = new Map<string, SourceProbeObservation>();
    const onSourceRefreshed = jest.fn();
    const props = {
      totalEpisodes: 3,
      value: 3,
      currentVideo: currentLabeled,
      currentSource: current.source,
      currentId: current.id,
      activeTab: 'sources' as const,
      probeMap: shared,
      onProbeChange: (key: string, observation: SourceProbeObservation) =>
        shared.set(key, observation),
      onSourceRefreshed,
    };
    const view = render(
      <EpisodeSelector
        {...props}
        availableSources={[currentLabeled, alternative]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '检测 备用源 的本集' }));
    await waitFor(() => expect(shared.size).toBe(1));
    expect(mockProbe.mock.calls[0][0]).toBe('https://fresh.example/3');
    expect(onSourceRefreshed).toHaveBeenCalledWith(fresh);
    expect(Array.from(shared.values())[0]).toMatchObject({
      episodeIndex: 0,
      episodeKey: 'identity:episode:3',
      url: 'https://fresh.example/3',
    });
    view.unmount();
    render(
      <section aria-label='重新打开的线路面板'>
        <EpisodeSelector
          {...props}
          availableSources={[currentLabeled, fresh]}
        />
      </section>
    );
    expect(
      within(
        screen.getByRole('region', { name: '重新打开的线路面板' })
      ).getByText('本集片段可加载（单次检测）')
    ).not.toBeNull();
    expect(mockProbe).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending address refresh on leaving the tab and ignores its late response', async () => {
    let resolveDetail: (response: Response) => void = () => undefined;
    global.fetch = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveDetail = resolve;
        })
    );
    const onProbeChange = jest.fn();
    const onSourceRefreshed = jest.fn();
    render(
      <EpisodeSelector
        totalEpisodes={3}
        value={3}
        currentVideo={current}
        currentSource={current.source}
        currentId={current.id}
        availableSources={[current, alternative]}
        onProbeChange={onProbeChange}
        onSourceRefreshed={onSourceRefreshed}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    fireEvent.click(screen.getByRole('button', { name: '检测 备用源 的本集' }));
    const requestSignal = jest.mocked(global.fetch).mock.calls[0][1]?.signal;
    fireEvent.click(screen.getByRole('button', { name: '选集' }));
    expect(requestSignal?.aborted).toBe(true);
    await act(async () =>
      resolveDetail({ ok: true, json: async () => alternative } as Response)
    );
    expect(mockProbe).not.toHaveBeenCalled();
    expect(onSourceRefreshed).not.toHaveBeenCalled();
    expect(onProbeChange).not.toHaveBeenCalled();
  });
});

describe('same-site alternate group controls', () => {
  it('shows separate groups, disables one missing the current episode, and only changes group after an explicit click', () => {
    const source: SearchResult = {
      ...current,
      ...parsePlaySources(
        '第1集$https://a.example/1.m3u8#第2集$https://a.example/2.m3u8$$$第2集$https://b.example/2.m3u8$$$第1集$https://c.example/1.m3u8',
        '主线$$$备用$$$缺集'
      ),
    };
    const onGroupChange = jest.fn();
    global.fetch = jest.fn() as typeof fetch;
    render(
      <EpisodeSelector
        totalEpisodes={2}
        value={2}
        currentVideo={source}
        currentSource={source.source}
        currentId={source.id}
        availableSources={[source]}
        activeTab='sources'
        onGroupChange={onGroupChange}
      />
    );
    expect(
      (screen.getByRole('button', { name: '主线 · 当前' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: '缺集 · 缺少本集',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '备用' }));
    expect(onGroupChange).toHaveBeenCalledWith(
      source.play_groups?.find((group) => group.name === '备用')?.id
    );
    global.fetch = originalFetch;
  });
});
