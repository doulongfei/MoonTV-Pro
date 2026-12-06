import { fetchTextWithTimeout, throwIfAborted } from './request-control';
import type { DoubanItem, DoubanResult } from './types';

export interface DoubanCategoriesParams {
  kind: 'tv' | 'movie';
  category: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}

interface DoubanCategoryApiResponse {
  items: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    pic: { large: string; normal: string };
    rating: { value: number };
  }>;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DOUBAN_REQUEST_TIMEOUT_MS = 10000;

async function readJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  // The shared helper cancels the real transport and covers reading the body.
  const text = await fetchTextWithTimeout(
    url,
    { Accept: 'application/json, text/plain, */*' },
    signal,
    DOUBAN_REQUEST_TIMEOUT_MS
  );
  throwIfAborted(signal);
  return JSON.parse(text) as T;
}

/** A blocked preference store falls back to the same-origin API. */
export function getDoubanProxyUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem('doubanProxyUrl')?.trim() || null;
  } catch {
    return null;
  }
}

export function shouldUseDoubanClient(): boolean {
  return getDoubanProxyUrl() !== null;
}

function requestParams(params: DoubanCategoriesParams): URLSearchParams {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;
  if (!['tv', 'movie'].includes(kind)) {
    throw new Error('kind 参数必须是 tv 或 movie');
  }
  if (!category || !type) {
    throw new Error('category 和 type 参数不能为空');
  }
  if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 100) {
    throw new Error('pageLimit 必须在 1-100 之间');
  }
  if (!Number.isInteger(pageStart) || pageStart < 0) {
    throw new Error('pageStart 不能小于 0');
  }
  return new URLSearchParams({
    kind,
    category,
    type,
    limit: String(pageLimit),
    start: String(pageStart),
  });
}

/** Browser proxy mode retains the configured proxy URL and supports cancellation. */
export async function fetchDoubanCategories(
  params: DoubanCategoriesParams,
  signal?: AbortSignal
): Promise<DoubanResult> {
  throwIfAborted(signal);
  const query = requestParams(params);
  query.delete('kind');
  const target = `https://m.douban.com/rexxar/api/v2/subject/recent_hot/${params.kind}?${query}`;
  const proxy = getDoubanProxyUrl();
  const data = await readJson<DoubanCategoryApiResponse>(
    proxy ? `${proxy}${encodeURIComponent(target)}` : target,
    signal
  );
  if (!Array.isArray(data.items)) {
    throw new Error('豆瓣暂未返回有效内容，请稍后重试');
  }
  const list: DoubanItem[] = data.items.map((item) => ({
    id: item.id,
    title: item.title,
    poster: item.pic?.normal || item.pic?.large || '',
    rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
  }));
  return { code: 200, message: '获取成功', list };
}

/** Cached metadata; the optional signal is excluded from the cache identity. */
export async function getDoubanCategories(
  params: DoubanCategoriesParams,
  signal?: AbortSignal
): Promise<DoubanResult> {
  throwIfAborted(signal);
  const query = requestParams(params);
  const cacheKey = `douban_categories_${JSON.stringify(params)}`;
  if (typeof window !== 'undefined') {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (
          Number.isFinite(parsed.timestamp) &&
          Date.now() - parsed.timestamp >= 0 &&
          Date.now() - parsed.timestamp < CACHE_TTL_MS &&
          parsed.data?.code === 200 &&
          Array.isArray(parsed.data.list)
        ) {
          throwIfAborted(signal);
          return parsed.data;
        }
        localStorage.removeItem(cacheKey);
      }
    } catch {
      // Corrupt, blocked or full storage must not turn a valid request into an error.
    }
  }

  const result = shouldUseDoubanClient()
    ? await fetchDoubanCategories(params, signal)
    : await readJson<DoubanResult>(`/api/douban/categories?${query}`, signal);
  throwIfAborted(signal);
  if (result.code !== 200 || !Array.isArray(result.list)) {
    throw new Error(result.message || '暂时无法获取内容，请稍后重试');
  }

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(
        cacheKey,
        JSON.stringify({ timestamp: Date.now(), data: result })
      );
    } catch {
      // The successfully received list remains usable without persistent caching.
    }
  }
  return result;
}
