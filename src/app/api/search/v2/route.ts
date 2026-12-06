import { getAvailableApiSites, getConfig } from '@/lib/config';
import { createRequestScope, throwIfAborted } from '@/lib/request-control';
import { searchSources, sourceCacheScope } from '@/lib/search-service';
import {
  completeSearch,
  SEARCH_DEADLINE_MS,
  SearchCompletion,
} from '@/lib/search-types';

export const runtime = 'nodejs';

const headers = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'private, no-store, no-transform',
};

/** The budget starts before configuration, then includes every source and page. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get('q')?.trim() || '';
  if (!query || query.length > 200)
    return new Response('Invalid query', { status: 400, headers });

  const scope = createRequestScope(request.signal, SEARCH_DEADLINE_MS);
  try {
    const config = await getConfig(scope.signal);
    throwIfAborted(scope.signal);
    const sites = await getAvailableApiSites(scope.signal);
    const encoder = new TextEncoder();
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const finish = (completion: SearchCompletion) => {
          if (closed) return;
          closed = true;
          scope.dispose();
          try {
            if (!request.signal.aborted) {
              controller.enqueue(
                encoder.encode(
                  `event: end\ndata: ${JSON.stringify(completion)}\n\n`
                )
              );
            }
            controller.close();
          } catch {
            scope.abort();
          }
        };

        void searchSources(sites, query, {
          signal: scope.signal,
          concurrency: config.SiteConfig.SearchConcurrencyLimit,
          maxPages: config.SiteConfig.SearchDownstreamMaxPage,
          cacheScope: sourceCacheScope(sites),
          onResults: (site, results, page) => {
            if (closed || scope.signal.aborted) return;
            try {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    source: site.name,
                    results,
                    page,
                  })}\n\n`
                )
              );
            } catch {
              closed = true;
              scope.abort();
              scope.dispose();
            }
          },
        }).then(
          (summary) => finish(completeSearch(summary)),
          () => finish({ partial: true, outcome: 'unavailable' })
        );
      },
      cancel() {
        closed = true;
        scope.abort();
        scope.dispose();
      },
    });

    return new Response(stream, { headers });
  } catch (error) {
    scope.dispose();
    return new Response(
      JSON.stringify({
        error: '搜索准备失败，请稍后重试',
        partial: true,
        outcome: 'unavailable',
      }),
      {
        status: request.signal.aborted
          ? 499
          : (error as Error).name === 'TimeoutError'
          ? 504
          : 503,
        headers: {
          'Cache-Control': 'private, no-store',
          'Content-Type': 'application/json',
        },
      }
    );
  }
}
