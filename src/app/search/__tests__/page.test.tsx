/* eslint-env jest */
import { act, fireEvent, render, screen } from '@testing-library/react';

import { streamSearch } from '@/lib/search-stream';
import type { SearchCompletion } from '@/lib/search-types';
import type { SearchResult } from '@/lib/types';

import SearchPage from '../page';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/db.client', () => ({
  getSearchHistory: jest.fn(async () => []),
  addSearchHistory: jest.fn(async () => undefined),
  deleteSearchHistory: jest.fn(async () => undefined),
  clearSearchHistory: jest.fn(async () => undefined),
  subscribeToDataUpdates: jest.fn(() => () => undefined),
}));
jest.mock('@/lib/search-stream', () => ({
  ...jest.requireActual('@/lib/search-stream'),
  streamSearch: jest.fn(),
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({
    title,
    items,
    query,
  }: {
    title?: string;
    items?: SearchResult[];
    query?: string;
  }) => (
    <a href='/mock-play' data-query={query || ''}>
      {items?.[0].title || title}
    </a>
  ),
}));

type PendingSearch = {
  query: string;
  signal: AbortSignal;
  deliver: (results: SearchResult[]) => void;
  finish: (completion: SearchCompletion) => void;
};
let searches: PendingSearch[];
const mockSearch = jest.mocked(streamSearch);

function film(id: string, title: string, desc?: string): SearchResult {
  return {
    id,
    source: id,
    source_name: id,
    title,
    desc,
    year: '2026',
    poster: '',
    episodes: ['one.m3u8'],
  };
}
function enter(query: string) {
  window.history.replaceState(
    null,
    '',
    '/search?q=' + encodeURIComponent(query)
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  searches = [];
  mockSearch.mockImplementation(
    (query, signal, deliver) =>
      new Promise((finish) => {
        searches.push({ query, signal, deliver, finish });
      })
  );
  enter('疾风劲草');
});

it('keeps result ordering and card query context tied to the submitted query while editing a draft', async () => {
  render(<SearchPage />);
  await act(async () => {
    searches[0].deliver([film('a', '疾风劲草'), film('b', '小城良方')]);
    searches[0].finish({ partial: false, outcome: 'complete' });
  });
  fireEvent.click(
    screen.getByRole('button', { name: /展开其他来源返回的内容/ })
  );
  const before = screen
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('data-query')]);
  fireEvent.change(screen.getByRole('textbox', { name: '搜索电影、电视剧' }), {
    target: { value: '小城良方' },
  });
  expect(searches).toHaveLength(1);
  expect(
    screen.getByRole('heading', { name: '“疾风劲草” 的搜索结果' })
  ).toBeInTheDocument();
  expect(
    screen
      .getAllByRole('link')
      .map((link) => [link.textContent, link.getAttribute('data-query')])
  ).toEqual(before);
  expect(screen.getByRole('link', { name: '疾风劲草' })).toHaveAttribute(
    'data-query',
    ''
  );
  fireEvent.submit(screen.getByRole('search'));
  expect(mockPush).toHaveBeenCalledWith(
    '/search?q=' + encodeURIComponent('小城良方')
  );
});

it('keeps partial matches visible and makes low-confidence aliases available through an explicit expansion', async () => {
  render(<SearchPage />);
  await act(async () => {
    searches[0].deliver([
      film('exact', '疾风劲草'),
      film('alias', 'Strong Grass', '又名疾风劲草'),
      film('unknown', 'The Storm'),
      film('noise', 'NBA 总决赛'),
    ]);
    searches[0].finish({ partial: true, outcome: 'partial' });
  });
  expect(
    screen.getByText('部分来源请求失败或超时，已保留收到的搜索结果。')
  ).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '疾风劲草' })).toBeInTheDocument();
  expect(
    screen.getByRole('link', { name: 'Strong Grass' })
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('link', { name: 'NBA 总决赛' })
  ).not.toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '合并同片来源' })).toBeChecked();
  const toggle = screen.getByRole('button', {
    name: /展开其他来源返回的内容（2）/,
  });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  expect(screen.getByRole('link', { name: 'The Storm' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'NBA 总决赛' })).toBeInTheDocument();
});

it('aborts the old submitted search and ignores its late batch and completion', async () => {
  const view = render(<SearchPage />);
  const previous = searches[0];
  enter('小城良方');
  view.rerender(<SearchPage />);
  expect(previous.signal.aborted).toBe(true);
  expect(searches[1].query).toBe('小城良方');
  await act(async () => {
    searches[1].deliver([film('new', '小城良方')]);
    previous.deliver([film('old', '疾风劲草')]);
    previous.finish({ partial: true, outcome: 'unavailable' });
    searches[1].finish({ partial: false, outcome: 'complete' });
  });
  expect(screen.getByRole('link', { name: '小城良方' })).toBeInTheDocument();
  expect(screen.queryByText('疾风劲草')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: '重试搜索' })
  ).not.toBeInTheDocument();
});
