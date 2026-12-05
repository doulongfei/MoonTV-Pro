import { getAvailableApiSites, getConfig } from '@/lib/config';
import { createRequestScope } from '@/lib/request-control';
import { searchSources, sourceCacheScope } from '@/lib/search-service';

export const runtime = 'edge';

/** Each completed page is emitted immediately; cancellation propagates to upstream work. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get('q')?.trim() || '';
  if (!query || query.length > 200)
    return new Response('Invalid query', { status: 400 });

  const config = await getConfig();
  const sites = await getAvailableApiSites();
  const encoder = new TextEncoder();
  const scope = createRequestScope(request.signal, 12000);
  let closed = false;
  let removeAbortListener = () => undefined as void;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = (partial: boolean) => {
        if (closed) return;
        closed = true;
        removeAbortListener();
        scope.dispose();
        try {
          if (!request.signal.aborted) {
            controller.enqueue(
              encoder.encode(
                `event: end\ndata: ${JSON.stringify({ partial })}\n\n`
              )
            );
          }
          controller.close();
        } catch {
          scope.abort();
        }
      };
      const onAbort = () => finish(true);
      scope.signal.addEventListener('abort', onAbort, { once: true });
      removeAbortListener = () =>
        scope.signal.removeEventListener('abort', onAbort);
      if (scope.signal.aborted) {
        finish(true);
        return;
      }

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
            removeAbortListener();
            scope.abort();
            scope.dispose();
          }
        },
      }).then(
        () => finish(scope.signal.aborted),
        () => finish(true)
      );
    },
    cancel() {
      closed = true;
      removeAbortListener();
      scope.abort();
      scope.dispose();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // Only scoped server-side metadata is shared, never an authenticated response stream.
      'Cache-Control': 'private, no-store, no-transform',
    },
  });
}
