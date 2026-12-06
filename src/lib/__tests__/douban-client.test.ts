/** @jest-environment node */
/* eslint-env jest */
import {
  DOUBAN_REQUEST_TIMEOUT_MS,
  DoubanCategoriesParams,
  getDoubanCategories,
} from '@/lib/douban.client';
import type { DoubanResult } from '@/lib/types';

const originalFetch = global.fetch;
const params: DoubanCategoriesParams = {
  kind: 'movie',
  category: '豆瓣高分',
  type: '全部',
  pageLimit: 25,
  pageStart: 0,
};
const data: DoubanResult = {
  code: 200,
  message: '获取成功',
  list: [{ id: '1', title: '测试电影', poster: '', rate: '8.0', year: '2026' }],
};
let values: Map<string, string>;
let storage: { getItem: jest.Mock; setItem: jest.Mock; removeItem: jest.Mock };

beforeEach(() => {
  jest.useFakeTimers();
  values = new Map();
  storage = {
    getItem: jest.fn((key: string) => values.get(key) || null),
    setItem: jest.fn((key: string, value: string) => values.set(key, value)),
    removeItem: jest.fn((key: string) => values.delete(key)),
  };
  Object.defineProperty(global, 'window', { configurable: true, value: {} });
  Object.defineProperty(global, 'localStorage', {
    configurable: true,
    value: storage,
  });
});
afterEach(() => {
  global.fetch = originalFetch;
  Reflect.deleteProperty(global, 'window');
  Reflect.deleteProperty(global, 'localStorage');
  jest.useRealTimers();
});

it.each([false, true])(
  'cancels the actual fetch while reading its body (proxy: %s)',
  async (proxy) => {
    if (proxy) values.set('doubanProxyUrl', 'https://proxy.example/?url=');
    let transportSignal: AbortSignal | undefined;
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      transportSignal = init?.signal as AbortSignal;
      return {
        ok: true,
        text: () => new Promise<string>(() => undefined),
      } as Response;
    }) as typeof fetch;
    const controller = new AbortController();
    const request = getDoubanCategories(params, controller.signal);
    const rejection = expect(request).rejects.toMatchObject({
      name: 'AbortError',
    });
    await Promise.resolve();
    controller.abort();
    await rejection;
    expect(transportSignal?.aborted).toBe(true);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
    if (proxy)
      expect(jest.mocked(global.fetch).mock.calls[0][0]).toEqual(
        expect.stringContaining('https://proxy.example/?url=')
      );
  }
);

it('bounds a stalled body after headers instead of leaving a category loading forever', async () => {
  let transportSignal: AbortSignal | undefined;
  global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
    transportSignal = init?.signal as AbortSignal;
    return {
      ok: true,
      text: () => new Promise<string>(() => undefined),
    } as Response;
  }) as typeof fetch;
  const request = getDoubanCategories(params);
  const rejection = expect(request).rejects.toMatchObject({
    name: 'TimeoutError',
  });
  await Promise.resolve();
  jest.advanceTimersByTime(DOUBAN_REQUEST_TIMEOUT_MS);
  await rejection;
  expect(transportSignal?.aborted).toBe(true);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('returns a successful response even when local preference/cache reads and writes are blocked', async () => {
  storage.getItem.mockImplementation(() => {
    throw new Error('storage blocked');
  });
  storage.setItem.mockImplementation(() => {
    throw new Error('quota exceeded');
  });
  global.fetch = jest.fn(
    async () =>
      ({ ok: true, text: async () => JSON.stringify(data) } as Response)
  ) as typeof fetch;
  await expect(getDoubanCategories(params)).resolves.toEqual(data);
  const url = new URL(
    String(jest.mocked(global.fetch).mock.calls[0][0]),
    'https://app.example'
  );
  expect(url.pathname).toBe('/api/douban/categories');
  expect(url.searchParams.get('category')).toBe('豆瓣高分');
  expect(jest.getTimerCount()).toBe(0);
});

it('does not cache error responses and reuses only a successfully received list', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      text: async () =>
        JSON.stringify({ code: 500, message: '稍后重试', list: [] }),
    } as Response)
    .mockResolvedValueOnce({
      ok: true,
      text: async () => JSON.stringify(data),
    } as Response) as typeof fetch;
  await expect(getDoubanCategories(params)).rejects.toThrow('稍后重试');
  expect(storage.setItem).not.toHaveBeenCalled();
  await expect(getDoubanCategories(params)).resolves.toEqual(data);
  await expect(getDoubanCategories(params)).resolves.toEqual(data);
  expect(global.fetch).toHaveBeenCalledTimes(2);
  const controller = new AbortController();
  controller.abort();
  await expect(
    getDoubanCategories(params, controller.signal)
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(global.fetch).toHaveBeenCalledTimes(2);
});
