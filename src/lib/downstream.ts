import { API_CONFIG, ApiSite, getConfig } from '@/lib/config';
import { SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';

import { parseHlsUrlsFromText, parsePlaySources } from './play-source';
import { fetchTextWithTimeout, throwIfAborted } from './request-control';
import { metadataCacheTtl, SearchRequestCache } from './search-cache';

interface ApiSearchItem {
  vod_id?: string | number | null;
  vod_name: string;
  vod_pic?: string;
  vod_play_url?: string | null;
  vod_play_from?: string | null;
  vod_class?: string;
  vod_year?: string;
  vod_content?: string;
  vod_douban_id?: number;
  type_name?: string;
}

type IdentifiedApiSearchItem = ApiSearchItem & { vod_id: string | number };

interface ApiSearchResponse {
  list?: ApiSearchItem[];
  pagecount?: number | string;
}

export interface DownstreamOptions {
  signal?: AbortSignal;
  /** Derived only from the request's authorized/available source configuration. */
  cacheScope?: string;
  /** Explicit user retry/switch must resolve a fresh source URL. */
  fresh?: boolean;
}

export interface SearchPage {
  results: SearchResult[];
  pageCount: number;
}

const pageCache = new SearchRequestCache<SearchPage>();
const detailCache = new SearchRequestCache<SearchResult>();

function cacheKey(
  apiSite: ApiSite,
  kind: string,
  value: string,
  scope = ''
): string {
  // Include the actual endpoint and configuration, not just a reusable source key.
  return JSON.stringify([
    scope,
    apiSite.key,
    apiSite.name,
    apiSite.api,
    apiSite.detail || '',
    kind,
    value,
  ]);
}

function toSearchResult(
  item: IdentifiedApiSearchItem,
  apiSite: ApiSite
): SearchResult {
  let playSource = parsePlaySources(item.vod_play_url, item.vod_play_from);
  if (!playSource.episodes.length && item.vod_content) {
    playSource = parseHlsUrlsFromText(item.vod_content);
  }
  return {
    id: String(item.vod_id),
    title: item.vod_name.trim().replace(/\s+/g, ' '),
    poster: item.vod_pic || '',
    ...playSource,
    source: apiSite.key,
    source_name: apiSite.name,
    class: item.vod_class,
    year: String(item.vod_year || '').match(/\d{4}/)?.[0] || 'unknown',
    desc: cleanHtmlTags(item.vod_content || ''),
    type_name: item.type_name,
    douban_id: item.vod_douban_id,
  };
}

function validItems(data: ApiSearchResponse): IdentifiedApiSearchItem[] {
  if (!Array.isArray(data?.list)) return [];
  return data.list.filter(
    (item): item is IdentifiedApiSearchItem =>
      item &&
      (typeof item.vod_id === 'string' || typeof item.vod_id === 'number') &&
      /^[\w-]+$/.test(String(item.vod_id)) &&
      typeof item.vod_name === 'string'
  );
}

/** A single page is the cache and cancellation unit, so page two never holds page one. */
export function searchPageFromApi(
  apiSite: ApiSite,
  query: string,
  page = 1,
  options: DownstreamOptions = {}
): Promise<SearchPage> {
  const normalizedQuery = query.trim().replace(/\s+/g, ' ');
  const pageNumber = Math.max(1, Math.floor(page));
  return pageCache.get(
    cacheKey(
      apiSite,
      'search',
      JSON.stringify([normalizedQuery, pageNumber]),
      options.cacheScope
    ),
    async (signal) => {
      const path =
        pageNumber === 1
          ? API_CONFIG.search.path + encodeURIComponent(normalizedQuery)
          : API_CONFIG.search.pagePath
              .replace('{query}', encodeURIComponent(normalizedQuery))
              .replace('{page}', String(pageNumber));
      const text = await fetchTextWithTimeout(
        apiSite.api + path,
        API_CONFIG.search.headers,
        signal
      );
      const data = JSON.parse(text) as ApiSearchResponse;
      const pageCount = Number(data?.pagecount) || 1;
      return {
        results: validItems(data).map((item) => toSearchResult(item, apiSite)),
        pageCount: Math.max(1, Math.min(100, Math.floor(pageCount))),
      };
    },
    { signal: options.signal, ttl: (data) => metadataCacheTtl(data.results) }
  );
}

/**
 * Compatibility wrapper for cron and single-source consumers. Streaming routes
 * schedule searchPageFromApi directly and emit each completed page immediately.
 */
export async function searchFromApi(
  apiSite: ApiSite,
  query: string,
  options: DownstreamOptions & { maxPages?: number } = {}
): Promise<SearchResult[]> {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  try {
    const configuredPages =
      options.maxPages ??
      (await getConfig()).SiteConfig.SearchDownstreamMaxPage;
    const maxPages = Math.max(
      1,
      Math.min(10, Math.floor(configuredPages || 1))
    );
    let lastPage = 1;
    for (let page = 1; page <= lastPage; page++) {
      throwIfAborted(options.signal);
      const data = await searchPageFromApi(apiSite, query, page, options);
      lastPage = Math.min(data.pageCount, maxPages);
      data.results.forEach((result) => {
        if (seen.has(result.id)) return;
        seen.add(result.id);
        results.push(result);
      });
    }
  } catch {
    // Keep successful pages on an upstream failure, but honor caller cancellation.
    throwIfAborted(options.signal);
  }
  return results;
}

export function getDetailFromApi(
  apiSite: ApiSite,
  id: string,
  options: DownstreamOptions = {}
): Promise<SearchResult> {
  return detailCache.get(
    cacheKey(apiSite, 'detail', id, options.cacheScope),
    async (signal) => {
      const detailUrl = `${apiSite.api}${
        API_CONFIG.detail.path
      }${encodeURIComponent(id)}`;
      // Transport failures and cancellation keep their original error. Only an
      // unsupported/empty JSON payload should try the configured HTML format.
      const text = await fetchTextWithTimeout(
        detailUrl,
        API_CONFIG.detail.headers,
        signal
      );
      throwIfAborted(signal);
      let apiError: unknown;
      try {
        const data = JSON.parse(text) as ApiSearchResponse;
        const items = Array.isArray(data?.list) ? data.list : [];
        const exactMatch = items.find(
          (entry) =>
            entry &&
            entry.vod_id !== undefined &&
            entry.vod_id !== null &&
            String(entry.vod_id) === id &&
            typeof entry.vod_name === 'string'
        );
        // Only an unambiguous single result may omit its ID. Never relabel an
        // explicitly different title or guess among several unidentified items.
        const single = items.length === 1 ? items[0] : undefined;
        const unidentifiedSingle =
          single &&
          (single.vod_id === undefined || single.vod_id === null) &&
          typeof single.vod_name === 'string'
            ? single
            : undefined;
        const item = exactMatch || unidentifiedSingle;
        if (!item) throw new Error('获取到的详情内容无效');
        const result = toSearchResult({ ...item, vod_id: id }, apiSite);
        if (result.episodes.length) return result;
        apiError = new Error('详情未提供可播放地址，请尝试其他来源');
      } catch (error) {
        apiError = error;
      }
      // Some legacy sources need HTML extraction. Prefer their configured JSON
      // API so a working feed is not blocked by a verification page on the website.
      if (apiSite.detail) return handleSpecialSourceDetail(id, apiSite, signal);
      throw apiError;
    },
    {
      signal: options.signal,
      fresh: options.fresh,
      ttl: (result) => metadataCacheTtl([result]),
    }
  );
}

async function handleSpecialSourceDetail(
  id: string,
  apiSite: ApiSite,
  signal: AbortSignal
): Promise<SearchResult> {
  const detailUrl = `${
    apiSite.detail
  }/index.php/vod/detail/id/${encodeURIComponent(id)}.html`;
  const html = await fetchTextWithTimeout(
    detailUrl,
    API_CONFIG.detail.headers,
    signal
  );
  const playSource = parseHlsUrlsFromText(html);
  if (!playSource.episodes.length)
    throw new Error('详情页未提供可播放地址，请尝试其他来源');
  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const descMatch = html.match(
    /<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/
  );
  const coverMatch = html.match(/https?:\/\/[^"'\s<>]+?\.jpg(?:\?[^"'\s<>]*)?/);
  const yearMatch = html.match(/>(\d{4})</);
  return {
    id,
    title: titleMatch ? titleMatch[1].trim() : '',
    poster: coverMatch?.[0] || '',
    ...playSource,
    source: apiSite.key,
    source_name: apiSite.name,
    class: '',
    year: yearMatch?.[1] || 'unknown',
    desc: cleanHtmlTags(descMatch?.[1] || ''),
    type_name: '',
    douban_id: 0,
  };
}
