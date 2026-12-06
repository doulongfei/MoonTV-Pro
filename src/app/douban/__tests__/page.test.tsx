/* eslint-env jest */
import { act, fireEvent, render, screen } from '@testing-library/react';

import {
  DoubanCategoriesParams,
  getDoubanCategories,
} from '@/lib/douban.client';
import type { DoubanItem, DoubanResult } from '@/lib/types';

import DoubanPage from '../page';

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/douban.client', () => ({ getDoubanCategories: jest.fn() }));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <a href='/mock-play'>{title}</a>,
}));
jest.mock('@/components/DoubanCardSkeleton', () => ({
  __esModule: true,
  default: () => <div data-testid='skeleton' />,
}));
jest.mock('@/components/DoubanSelector', () => ({
  __esModule: true,
  default: ({
    onPrimaryChange,
  }: {
    onPrimaryChange: (value: string) => void;
  }) => <button onClick={() => onPrimaryChange('最新')}>最新电影</button>,
}));

type PendingRequest = {
  params: DoubanCategoriesParams;
  signal?: AbortSignal;
  resolve: (result: DoubanResult) => void;
  reject: (reason: Error) => void;
};
let requests: PendingRequest[];
let observers: Array<{
  callback: IntersectionObserverCallback;
  disconnect: jest.Mock;
}>;
const originalObserver = global.IntersectionObserver;
const mockCategories = jest.mocked(getDoubanCategories);

function item(id: string): DoubanItem {
  return { id, title: id, poster: '', rate: '', year: '2026' };
}
function result(items: DoubanItem[]): DoubanResult {
  return { code: 200, message: '获取成功', list: items };
}
function intersect() {
  const observer = observers[observers.length - 1];
  observer.callback(
    [{ isIntersecting: true } as IntersectionObserverEntry],
    {} as IntersectionObserver
  );
}

beforeEach(() => {
  requests = [];
  observers = [];
  window.history.replaceState(null, '', '/douban?type=movie');
  mockCategories.mockReset();
  mockCategories.mockImplementation(
    (params, signal) =>
      new Promise((resolve, reject) => {
        requests.push({ params, signal, resolve, reject });
      })
  );
  global.IntersectionObserver = jest.fn(
    (callback: IntersectionObserverCallback) => {
      const observer = { callback, disconnect: jest.fn() };
      observers.push(observer);
      return {
        observe: jest.fn(),
        unobserve: jest.fn(),
        disconnect: observer.disconnect,
      };
    }
  ) as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  global.IntersectionObserver = originalObserver;
});

it('settles an initial failure and retries the same category from its first page', async () => {
  render(<DoubanPage />);
  expect(screen.getByRole('status')).toHaveTextContent('正在加载内容');
  await act(async () => requests[0].reject(new Error('offline')));
  expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('暂时无法加载内容');
  expect(screen.queryByText('暂无相关内容')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(requests[0].signal?.aborted).toBe(true);
  expect(requests[1].params).toEqual(requests[0].params);
  expect(requests[1].params.pageStart).toBe(0);
  await act(async () => requests[1].resolve(result([item('恢复的影片')])));
  expect(screen.getByRole('link', { name: '恢复的影片' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('cancels a previous filter and ignores its response even when the transport returns after cancellation', async () => {
  const view = render(<DoubanPage />);
  const old = requests[0];
  fireEvent.click(screen.getByRole('button', { name: '最新电影' }));
  expect(old.signal?.aborted).toBe(true);
  expect(requests[1].params.category).toBe('最新');
  await act(async () => requests[1].resolve(result([item('最新结果')])));
  await act(async () => old.resolve(result([item('旧分类结果')])));
  expect(screen.getByRole('link', { name: '最新结果' })).toBeInTheDocument();
  expect(
    screen.queryByRole('link', { name: '旧分类结果' })
  ).not.toBeInTheDocument();
  view.unmount();
  expect(requests[1].signal?.aborted).toBe(true);
});

it('coalesces observer callbacks and retries a failed offset without skipping or duplicating items', async () => {
  render(<DoubanPage />);
  const first = Array.from({ length: 25 }, (_, index) => item('初始' + index));
  await act(async () => requests[0].resolve(result(first)));
  act(() => {
    intersect();
    intersect();
  });
  expect(requests).toHaveLength(2);
  expect(requests[1].params.pageStart).toBe(25);
  await act(async () => requests[1].reject(new Error('temporary failure')));
  expect(screen.getAllByRole('link')).toHaveLength(25);
  act(() => intersect());
  expect(requests).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '重试加载更多' }));
  expect(requests[2].params.pageStart).toBe(25);
  const second = [
    first[0],
    ...Array.from({ length: 24 }, (_, index) => item('后续' + index)),
  ];
  await act(async () => requests[2].resolve(result(second)));
  expect(screen.getAllByRole('link')).toHaveLength(49);
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  expect(requests[3].params.pageStart).toBe(50);
});

it('owns pagination and selectors by URL category so an old movie page cannot append to television', async () => {
  const view = render(<DoubanPage />);
  await act(async () =>
    requests[0].resolve(
      result(Array.from({ length: 25 }, (_, index) => item('电影' + index)))
    )
  );
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  const oldPage = requests[1];
  window.history.replaceState(null, '', '/douban?type=tv');
  view.rerender(<DoubanPage />);
  expect(oldPage.signal?.aborted).toBe(true);
  expect(requests[2].params).toMatchObject({
    kind: 'tv',
    category: 'tv',
    type: 'tv',
    pageStart: 0,
  });
  await act(async () => requests[2].resolve(result([item('电视剧结果')])));
  await act(async () => oldPage.resolve(result([item('迟到的电影分页')])));
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByRole('link', { name: '电视剧结果' })).toBeInTheDocument();
  expect(screen.queryByText('迟到的电影分页')).not.toBeInTheDocument();
});
