import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';

import { getAllFavorites, getAllPlayRecords } from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import type { DoubanResult, Favorite, PlayRecord } from '@/lib/types';

import Home from '../page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, ...props }: { children: ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('@/components/ContinueWatching', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({
    title,
    currentEpisode,
  }: {
    title: string;
    currentEpisode?: number;
  }) => (
    <div>
      {title}
      {currentEpisode ? ` · ${currentEpisode}` : ''}
    </div>
  ),
}));
jest.mock('@/components/SiteProvider', () => ({
  useSite: () => ({ announcement: '' }),
}));
jest.mock('@/lib/douban.client', () => ({ getDoubanCategories: jest.fn() }));
const mockListeners = new Map<string, (value: unknown) => void>();
jest.mock('@/lib/db.client', () => ({
  getAllFavorites: jest.fn(),
  getAllPlayRecords: jest.fn(),
  getFavoritesSnapshot: () => null,
  getPlayRecordsSnapshot: () => null,
  clearAllFavorites: jest.fn(async () => undefined),
  subscribeToDataUpdates: (
    name: string,
    callback: (value: unknown) => void
  ) => {
    mockListeners.set(name, callback);
    return () => mockListeners.delete(name);
  },
}));
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const empty: DoubanResult = { code: 200, message: '', list: [] };
const favorite: Favorite = {
  title: '已收藏影片',
  source_name: 'A',
  total_episodes: 3,
  year: '2026',
  cover: '',
  save_time: 10,
};
beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  (getDoubanCategories as jest.Mock).mockResolvedValue(empty);
  (getAllFavorites as jest.Mock).mockResolvedValue({});
  (getAllPlayRecords as jest.Mock).mockResolvedValue({});
});

it('keeps successful TV results when movies fail and retries only the failed section', async () => {
  (getDoubanCategories as jest.Mock).mockImplementation(
    ({ kind }: { kind: string }) =>
      kind === 'movie'
        ? Promise.reject(new Error('电影线路故障'))
        : Promise.resolve({
            ...empty,
            list: [
              {
                id: '1',
                title: '可看的剧集',
                poster: '',
                year: '2026',
                rate: '',
              },
            ],
          })
  );
  render(<Home />);
  await waitFor(() => expect(screen.getByText('可看的剧集')).toBeTruthy());
  const movies = screen.getByRole('region', { name: '热门电影' });
  expect(within(movies).getByRole('alert').textContent).toContain(
    '电影线路故障'
  );
  expect(within(movies).queryByText('暂无热门电影内容')).toBeNull();
  (getDoubanCategories as jest.Mock).mockResolvedValue(empty);
  fireEvent.click(within(movies).getByRole('button', { name: '重试热门电影' }));
  await waitFor(() =>
    expect(within(movies).getByText('暂无热门电影内容')).toBeTruthy()
  );
  const calls = (getDoubanCategories as jest.Mock).mock.calls;
  expect(calls.filter(([input]) => input.kind === 'movie')).toHaveLength(2);
  expect(calls.filter(([input]) => input.kind === 'tv')).toHaveLength(1);
  expect(screen.getByText('可看的剧集')).toBeTruthy();
});

it('renders favorites before slow history decoration and separates its optional error', async () => {
  const history = deferred<Record<string, PlayRecord>>();
  (getAllFavorites as jest.Mock).mockResolvedValue({ 'a+one': favorite });
  (getAllPlayRecords as jest.Mock).mockReturnValue(history.promise);
  render(<Home />);
  fireEvent.click(screen.getByRole('button', { name: '收藏夹' }));
  await waitFor(() => expect(screen.getByText('已收藏影片')).toBeTruthy());
  expect(screen.queryByText('暂无收藏内容')).toBeNull();
  await act(async () => history.reject(new Error('history unavailable')));
  expect(screen.getByText('已收藏影片')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('收藏仍可直接播放');
});

it('does not present an unavailable favorite collection as empty and offers a retry', async () => {
  (getAllFavorites as jest.Mock).mockRejectedValue(new Error('登录已失效'));
  render(<Home />);
  fireEvent.click(screen.getByRole('button', { name: '收藏夹' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('登录已失效')
  );
  expect(screen.queryByText('暂无收藏内容')).toBeNull();
  (getAllFavorites as jest.Mock).mockResolvedValue({});
  fireEvent.click(screen.getByRole('button', { name: '重试收藏' }));
  await waitFor(() => expect(screen.getByText('暂无收藏内容')).toBeTruthy());
});

it('does not replace a newer favorite event with a stale initial read', async () => {
  const read = deferred<Record<string, Favorite>>();
  (getAllFavorites as jest.Mock).mockReturnValue(read.promise);
  render(<Home />);
  fireEvent.click(screen.getByRole('button', { name: '收藏夹' }));
  act(() =>
    mockListeners.get('favoritesUpdated')?.({
      'b+two': { ...favorite, title: '刚添加的收藏' },
    })
  );
  await act(async () => read.resolve({ 'a+one': favorite }));
  expect(screen.getByText('刚添加的收藏')).toBeTruthy();
  expect(screen.queryByText('已收藏影片')).toBeNull();
});
