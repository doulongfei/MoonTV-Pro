/* eslint-env jest */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';

import { isFavorited, saveFavorite } from '@/lib/db.client';
import { recordSuccessfulSource } from '@/lib/player/source-selection';
import type { Favorite, SearchResult } from '@/lib/types';

import VideoCard from '../VideoCard';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    children,
    prefetch: _prefetch,
    ...props
  }: {
    children: ReactNode;
    prefetch?: boolean;
  }) => <a {...props}>{children}</a>,
}));
jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <span role='img' aria-label={alt} />,
}));
jest.mock('@/components/ImagePlaceholder', () => ({
  ImagePlaceholder: () => null,
}));
jest.mock('@/lib/utils', () => ({ processImageUrl: (value: string) => value }));
let mockFavoriteUpdate: ((data: Record<string, Favorite>) => void) | undefined;
jest.mock('@/lib/db.client', () => ({
  isFavorited: jest.fn(async () => false),
  subscribeToDataUpdates: (
    _event: string,
    callback: (data: Record<string, Favorite>) => void
  ) => {
    mockFavoriteUpdate = callback;
    return () => undefined;
  },
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  saveFavorite: jest.fn(async () => undefined),
  deleteFavorite: jest.fn(async () => undefined),
  deletePlayRecord: jest.fn(async () => undefined),
}));
function film(source: string, id = source): SearchResult {
  return {
    source,
    id,
    title: '测试剧',
    source_name: source,
    year: '2026',
    poster: 'https://example.org/a.jpg',
    episodes: ['one.m3u8', 'two.m3u8', 'three.m3u8'],
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  (isFavorited as jest.Mock).mockResolvedValue(false);
  (saveFavorite as jest.Mock).mockResolvedValue(undefined);
  localStorage.clear();
  mockFavoriteUpdate = undefined;
});

it('provides a real link carrying aggregate intent and the recent successful source', async () => {
  const first = film('a'),
    recent = film('b');
  recordSuccessfulSource({ ...recent, episodeNumber: 3 });
  await act(async () => {
    render(<VideoCard from='search' items={[first, recent]} />);
  });
  const link = screen.getByRole('link', { name: '播放 测试剧（2026）' });
  const url = new URL(link.getAttribute('href') || '', 'https://app.example');
  expect(url.searchParams.get('source')).toBe('b');
  expect(url.searchParams.get('prefer')).toBe('true');
  expect(url.searchParams.get('episode')).toBeNull();
  expect(link.tagName).toBe('A');
});

it('encodes an explicit source and uses an explicit first episode only for a confirmed replay', async () => {
  await act(async () => {
    render(
      <VideoCard
        from='favorite'
        title='测试剧'
        source='a&partner'
        id='id?x=1'
        year='2026'
        completed
      />
    );
  });
  const link = screen.getByRole('link', { name: '从头重播 测试剧（2026）' });
  const url = new URL(link.getAttribute('href') || '', 'https://app.example');
  expect(url.searchParams.get('source')).toBe('a&partner');
  expect(url.searchParams.get('id')).toBe('id?x=1');
  expect(url.searchParams.get('prefer')).toBeNull();
  expect(url.searchParams.get('episode')).toBe('1');
});

it('uses separate native action buttons and exposes errors instead of throwing from an async handler', async () => {
  (saveFavorite as jest.Mock).mockRejectedValue(
    new Error('收藏操作未能保存，请重试')
  );
  await act(async () => {
    render(
      <VideoCard
        from='search'
        title='测试剧'
        source='a'
        id='one'
        source_name='线路 A'
      />
    );
  });
  const favorite = screen.getByRole('button', { name: '收藏 测试剧' });
  expect(favorite.closest('a')).toBeNull();
  fireEvent.click(favorite);
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('收藏操作未能保存')
  );
  expect(saveFavorite).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('link', { name: /在豆瓣/ })).toBeNull();
});

it('a stale favorite-status read cannot replace a newer subscription snapshot', async () => {
  let resolve!: (value: boolean) => void;
  (isFavorited as jest.Mock).mockReturnValue(
    new Promise<boolean>((done) => {
      resolve = done;
    })
  );
  render(<VideoCard from='search' title='测试剧' source='a' id='one' />);
  act(() => mockFavoriteUpdate?.({ 'a+one': { title: '测试剧' } as Favorite }));
  await act(async () => resolve(false));
  expect(
    screen
      .getByRole('button', { name: '取消收藏 测试剧' })
      .getAttribute('aria-pressed')
  ).toBe('true');
});

it('distinguishes remove and completed actions and retains their accessible names', async () => {
  const remove = jest.fn(async () => undefined),
    complete = jest.fn(async () => undefined);
  await act(async () => {
    render(
      <VideoCard
        from='playrecord'
        title='测试剧'
        source='a'
        id='one'
        onRemove={remove}
        onToggleComplete={complete}
      />
    );
  });
  fireEvent.click(screen.getByRole('button', { name: '标记已看完 测试剧' }));
  await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
  expect(remove).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      screen
        .getByRole('button', { name: '移出继续观看 测试剧' })
        .hasAttribute('disabled')
    ).toBe(false)
  );
  fireEvent.click(screen.getByRole('button', { name: '移出继续观看 测试剧' }));
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
});
