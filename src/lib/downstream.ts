import { ApiSite, getConfig } from '@/lib/config';
import { SearchResult } from '@/lib/types';

import { buildMacCmsUrl, parseMacCmsResponse } from './maccms';
import { throwIfAborted } from './request-control';
import { metadataCacheTtl, SearchRequestCache } from './search-cache';
import {
  identifiedMacCmsItems,
  resolveSourceDetail,
  toSearchResult,
} from './source-detail';
import { fetchSourceText } from './source-transport';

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
    apiSite.state || 'active',
    kind,
    value,
  ]);
}

/** A single page is the cache and cancellation unit, so page two never holds page one. */
export function searchPageFromApi(
  apiSite: ApiSite,
  query: string,
  page = 1,
  options: DownstreamOptions = {}
): Promise<SearchPage> {
  if (apiSite.state === 'paused' || apiSite.state === 'archived')
    return Promise.reject(new Error('该来源不参与新搜索'));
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
      const response = await fetchSourceText(
        buildMacCmsUrl(apiSite.api, {
          query: normalizedQuery,
          page: pageNumber,
        }),
        'search',
        { signal }
      );
      const data = parseMacCmsResponse(response.text);
      const pageCount = Number(data?.pagecount) || 1;
      return {
        results: identifiedMacCmsItems(data).map((item) =>
          toSearchResult(item, apiSite, data.format)
        ),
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
  if (apiSite.state === 'archived')
    return Promise.reject(new Error('这条线路已归档，无法读取新的详情'));
  return detailCache.get(
    cacheKey(apiSite, 'detail', id, options.cacheScope),
    async (signal) =>
      (await resolveSourceDetail(apiSite, id, { signal })).result,
    {
      signal: options.signal,
      fresh: options.fresh,
      ttl: (result) => metadataCacheTtl([result]),
    }
  );
}
