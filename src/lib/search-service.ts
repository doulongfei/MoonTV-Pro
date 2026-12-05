import type { ApiSite } from './config';
import { searchPageFromApi } from './downstream';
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
): Promise<void> {
  const concurrency = Math.max(
    1,
    Math.min(8, Math.floor(options.concurrency || 8))
  );
  const maxPages = Math.max(1, Math.min(10, Math.floor(options.maxPages || 1)));
  const queue = sites.map((site) => ({ site, page: 1 }));
  const seen = new Set<string>();

  const worker = async () => {
    while (!options.signal.aborted) {
      const task = queue.shift();
      if (!task) return;
      try {
        const data = await searchPageFromApi(task.site, query, task.page, {
          signal: options.signal,
          cacheScope: options.cacheScope,
        });
        if (options.signal.aborted) return;
        const results = data.results.filter((result) => {
          const key = `${task.site.key}\u0000${result.id}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        if (results.length) options.onResults(task.site, results, task.page);
        if (task.page < Math.min(maxPages, data.pageCount)) {
          queue.push({ site: task.site, page: task.page + 1 });
        }
      } catch {
        // A failed source/page must not discard results from other sources or pages.
        if (options.signal.aborted) return;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, sites.length) }, worker)
  );
}
