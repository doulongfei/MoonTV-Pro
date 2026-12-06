/** @jest-environment node */
/* eslint-env jest */

import { searchPageFromApi } from '../downstream';
import { abortError } from '../request-control';
import { searchSources, sourceCacheScope } from '../search-service';
import { completeSearch } from '../search-types';
import type { SearchResult } from '../types';

jest.mock('../downstream', () => ({ searchPageFromApi: jest.fn() }));
const fetchPage = searchPageFromApi as jest.MockedFunction<
  typeof searchPageFromApi
>;
const sites = ['a', 'b', 'c'].map((key) => ({
  key,
  name: key,
  api: `https://${key}.example/api`,
}));
const result = (source: string, id: string): SearchResult => ({
  source,
  id,
  title: id,
  source_name: source,
  poster: '',
  year: '2026',
  episodes: [],
});
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('incremental source search', () => {
  beforeEach(() => fetchPage.mockReset());

  it('emits first pages before slow additional pages and schedules other sources fairly', async () => {
    let release: () => void = () => undefined;
    fetchPage.mockImplementation(async (site, _query, page) => {
      if (site.key === 'a' && page === 2)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return {
        results: [result(site.key, String(page))],
        pageCount: site.key === 'a' ? 2 : 1,
      };
    });
    const onResults = jest.fn();
    const request = searchSources(sites.slice(0, 2), 'title', {
      signal: new AbortController().signal,
      cacheScope: 'scope',
      concurrency: 1,
      maxPages: 2,
      onResults,
    });
    await tick();
    expect(onResults.mock.calls.map((call) => [call[0].key, call[2]])).toEqual([
      ['a', 1],
      ['b', 1],
    ]);
    expect(fetchPage.mock.calls.map((call) => [call[0].key, call[2]])).toEqual([
      ['a', 1],
      ['b', 1],
      ['a', 2],
    ]);
    release();
    await request;
    expect(onResults).toHaveBeenCalledTimes(3);
  });

  it('limits concurrent upstream work and cancels queued sources', async () => {
    fetchPage.mockImplementation(
      (_site, _query, _page, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(abortError()),
            { once: true }
          );
        })
    );
    const controller = new AbortController();
    const onResults = jest.fn();
    const request = searchSources(sites, 'title', {
      signal: controller.signal,
      cacheScope: 'scope',
      concurrency: 2,
      onResults,
    });
    await tick();
    expect(fetchPage).toHaveBeenCalledTimes(2);
    controller.abort();
    await request;
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(onResults).not.toHaveBeenCalled();
  });

  it('preserves successful results when another source fails and removes duplicate episodes across pages', async () => {
    fetchPage.mockImplementation(async (site) => {
      if (site.key === 'b') throw new Error('unavailable');
      return { results: [result(site.key, 'same-id')], pageCount: 2 };
    });
    const onResults = jest.fn();
    const summary = await searchSources(sites.slice(0, 2), 'title', {
      signal: new AbortController().signal,
      cacheScope: 'scope',
      concurrency: 2,
      maxPages: 2,
      onResults,
    });
    expect(onResults).toHaveBeenCalledTimes(1);
    expect(onResults.mock.calls[0][1]).toEqual([result('a', 'same-id')]);
    expect(completeSearch(summary)).toMatchObject({
      partial: true,
      outcome: 'partial',
      summary: {
        successfulSources: 1,
        failedSources: 1,
        successfulPages: 2,
        failedPages: 1,
        resultCount: 1,
      },
    });
    expect(sourceCacheScope(sites)).not.toBe(
      sourceCacheScope(sites.slice(0, 2))
    );
  });

  it('distinguishes all failed sources from a valid empty search', async () => {
    fetchPage.mockRejectedValue(new Error('upstream unavailable'));
    const options = {
      signal: new AbortController().signal,
      cacheScope: 'all-failed',
      onResults: jest.fn(),
    };
    const failed = await searchSources(sites, 'title', options);
    expect(completeSearch(failed)).toMatchObject({
      partial: true,
      outcome: 'unavailable',
      summary: { failedPages: 3, incompleteSources: 3, successfulPages: 0 },
    });
    fetchPage.mockResolvedValue({ results: [], pageCount: 1 });
    const empty = await searchSources(sites, 'title', options);
    expect(completeSearch(empty)).toMatchObject({
      partial: false,
      outcome: 'complete',
      summary: { successfulPages: 3, resultCount: 0 },
    });
  });

  it('reports a later timed-out page without losing earlier results', async () => {
    fetchPage.mockImplementation(async (site, _query, page) => {
      if (page === 2) {
        const error = new Error('timeout');
        error.name = 'TimeoutError';
        throw error;
      }
      return { results: [result(site.key, '1')], pageCount: 2 };
    });
    const summary = await searchSources(sites.slice(0, 1), 'title', {
      signal: new AbortController().signal,
      cacheScope: 'later-page-timeout',
      maxPages: 2,
      onResults: jest.fn(),
    });
    expect(completeSearch(summary)).toMatchObject({
      partial: true,
      outcome: 'partial',
      summary: { successfulPages: 1, timedOutPages: 1, resultCount: 1 },
    });
  });
});
