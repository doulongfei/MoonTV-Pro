import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react';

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

describe('explicit current-episode source detection', () => {
  beforeEach(() => {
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
    expect(screen.queryByRole('button', { name: /刷新检测失败/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '检测 备用源 的本集' }));
    expect(mockProbe).toHaveBeenCalledTimes(1);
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
    const firstSignal = mockProbe.mock.calls[0][1]?.signal;
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: '选集' }))
    );
    expect(firstSignal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '换源' }));
    fireEvent.click(screen.getByRole('button', { name: '检测 备用源 的本集' }));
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
});
