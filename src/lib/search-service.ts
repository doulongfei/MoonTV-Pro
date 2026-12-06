import type { ApiSite } from './config';
import { searchPageFromApi } from './downstream';
import { throwIfAborted } from './request-control';
import type { SearchSummary } from './search-types';
import type { SearchResult } from './types';

/** Callers still resolve available sources before every cache lookup. */
export function sourceCacheScope(sites: ApiSite[]): string {
  return JSON.stringify(
    sites
      .map((site) => [site.key, site.api, site.detail || '', site.name])
      .sort((left, right) => left[0].localeCompare(right[0]))
  );
}

interface SearchSourcesOptions {
  signal: AbortSignal;
  concurrency?: number;
  maxPages?: number;
  cacheScope: string;
  onResults: (site: ApiSite, results: SearchResult[], page: number) => void;
}

/** Fair queue: all first pages are queued before any source's additional pages. */
export async function searchSources(
  sites: ApiSite[],
  query: string,
  options: SearchSourcesOptions
): Promise<SearchSummary> {
  const concurrency = Math.max(
    1,
    Math.min(8, Math.floor(options.concurrency || 8))
  );
  const maxPages = Math.max(1, Math.min(10, Math.floor(options.maxPages || 1)));
  const queue = sites.map((site) => ({ site, page: 1 }));
  const seen = new Set<string>();
  const sourceStatus = new Map(
    sites.map((site) => [
      site.key,
      { successes: 0, failures: 0, complete: false },
    ])
  );
  const summary: SearchSummary = {
    totalSources: sites.length,
    successfulSources: 0,
    failedSources: 0,
    incompleteSources: 0,
    successfulPages: 0,
    failedPages: 0,
    timedOutPages: 0,
    cancelledPages: 0,
    resultCount: 0,
  };

  const worker = async () => {
    while (!options.signal.aborted) {
      const task = queue.shift();
      if (!task) return;
      const status = sourceStatus.get(task.site.key);
      if (!status) continue;
      try {
        const data = await searchPageFromApi(task.site, query, task.page, {
          signal: options.signal,
          cacheScope: options.cacheScope,
        });
        throwIfAborted(options.signal);
        status.successes++;
        summary.successfulPages++;
        const results = data.results.filter((result) => {
          const key = `${task.site.key}\u0000${result.id}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        summary.resultCount += results.length;
        if (results.length) options.onResults(task.site, results, task.page);
        if (task.page < Math.min(maxPages, data.pageCount)) {
          queue.push({ site: task.site, page: task.page + 1 });
        } else status.complete = true;
      } catch (error) {
        // A failed source/page must not discard results from other sources or pages.
        status.failures++;
        const reason = options.signal.aborted ? options.signal.reason : error;
        if (reason instanceof Error && reason.name === 'TimeoutError')
          summary.timedOutPages++;
        else if (options.signal.aborted) summary.cancelledPages++;
        else summary.failedPages++;
        if (options.signal.aborted) return;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, sites.length) }, worker)
  );
  for (const status of Array.from(sourceStatus.values())) {
    if (status.successes > 0) summary.successfulSources++;
    else if (status.failures > 0) summary.failedSources++;
    if (!status.complete || status.failures > 0) summary.incompleteSources++;
  }
  return summary;
}
