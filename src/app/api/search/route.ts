import { NextResponse } from 'next/server';

import { getAvailableApiSites, getConfig } from '@/lib/config';
import { createRequestScope, throwIfAborted } from '@/lib/request-control';
import { searchSources, sourceCacheScope } from '@/lib/search-service';
import { completeSearch, SEARCH_DEADLINE_MS } from '@/lib/search-types';
import { SearchResult } from '@/lib/types';

const headers = { 'Cache-Control': 'private, no-store' };

/** Compatibility JSON endpoint; playback should use a known detail or the SSE route. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get('q')?.trim() || '';
  if (!query) return NextResponse.json({ results: [] }, { headers });
  if (query.length > 200)
    return NextResponse.json({ error: '搜索词过长' }, { status: 400, headers });

  const scope = createRequestScope(request.signal, SEARCH_DEADLINE_MS);
  const results: SearchResult[] = [];
  try {
    const config = await getConfig(scope.signal);
    const sites = await getAvailableApiSites(scope.signal);
    throwIfAborted(scope.signal);
    const summary = await searchSources(sites, query, {
      signal: scope.signal,
      concurrency: config.SiteConfig.SearchConcurrencyLimit,
      maxPages: 1,
      cacheScope: sourceCacheScope(sites),
      onResults: (_site, pageResults) => results.push(...pageResults),
    });
    return NextResponse.json(
      { results, ...completeSearch(summary) },
      { headers }
    );
  } catch (error) {
    if (request.signal.aborted)
      return NextResponse.json(
        { error: '请求已取消' },
        { status: 499, headers }
      );
    if (scope.signal.aborted || (error as Error).name === 'TimeoutError')
      return NextResponse.json(
        {
          results,
          partial: true,
          outcome: 'unavailable',
          error: '搜索准备超时，请重试',
        },
        { status: 504, headers }
      );
    return NextResponse.json(
      {
        results,
        partial: true,
        outcome: 'unavailable',
        error: '搜索暂时不可用，请重试',
      },
      { status: 503, headers }
    );
  } finally {
    scope.dispose();
  }
}
