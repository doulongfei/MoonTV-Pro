import { NextResponse } from 'next/server';

import { getAvailableApiSites, getConfig } from '@/lib/config';
import { createRequestScope, throwIfAborted } from '@/lib/request-control';
import { searchSources, sourceCacheScope } from '@/lib/search-service';
import { SearchResult } from '@/lib/types';

const headers = { 'Cache-Control': 'private, no-store' };

/** Compatibility JSON endpoint; playback should use a known detail or the SSE route. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get('q')?.trim() || '';
  if (!query) return NextResponse.json({ results: [] }, { headers });
  if (query.length > 200)
    return NextResponse.json({ error: '搜索词过长' }, { status: 400, headers });

  const scope = createRequestScope(request.signal, 4500);
  const results: SearchResult[] = [];
  try {
    const config = await getConfig();
    const sites = await getAvailableApiSites();
    throwIfAborted(scope.signal);
    await searchSources(sites, query, {
      signal: scope.signal,
      concurrency: config.SiteConfig.SearchConcurrencyLimit,
      maxPages: 1,
      cacheScope: sourceCacheScope(sites),
      onResults: (_site, pageResults) => results.push(...pageResults),
    });
    return NextResponse.json(
      { results, partial: scope.signal.aborted },
      { headers }
    );
  } catch {
    if (request.signal.aborted)
      return NextResponse.json(
        { error: '请求已取消' },
        { status: 499, headers }
      );
    if (scope.signal.aborted)
      return NextResponse.json({ results, partial: true }, { headers });
    return NextResponse.json({ error: '搜索失败' }, { status: 500, headers });
  } finally {
    scope.dispose();
  }
}
