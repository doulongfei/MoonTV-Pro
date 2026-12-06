/** @jest-environment node */
/* eslint-env jest */
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { searchPageFromApi } from '@/lib/downstream';
import { SEARCH_DEADLINE_MS } from '@/lib/search-types';

import { GET as jsonSearch } from '../route';
import { GET as streamSearch } from '../v2/route';

jest.mock('next/server', () => {
  const primitives = jest.requireActual(
    'next/dist/compiled/@edge-runtime/primitives'
  );
  Object.assign(globalThis, {
    Request: primitives.Request,
    Response: primitives.Response,
    Headers: primitives.Headers,
    ReadableStream: primitives.ReadableStream,
    TextEncoder: primitives.TextEncoder,
  });
  return jest.requireActual('next/server');
});
jest.mock('@/lib/config', () => ({
  getConfig: jest.fn(),
  getAvailableApiSites: jest.fn(),
}));
jest.mock('@/lib/downstream', () => ({ searchPageFromApi: jest.fn() }));

const loadConfig = getConfig as jest.MockedFunction<typeof getConfig>;
const fetchPage = searchPageFromApi as jest.MockedFunction<
  typeof searchPageFromApi
>;
const configuration = {
  SiteConfig: { SearchConcurrencyLimit: 2, SearchDownstreamMaxPage: 2 },
  SourceConfig: [{ key: 'a', name: 'a', api: 'https://a.invalid' }],
} as Awaited<ReturnType<typeof getConfig>>;
const request = () => new Request('https://tv.example/api/search/v2?q=test');

describe('search route completion and total deadline', () => {
  beforeEach(() => {
    loadConfig.mockReset().mockResolvedValue(configuration);
    jest
      .mocked(getAvailableApiSites)
      .mockReset()
      .mockResolvedValue(configuration.SourceConfig);
    fetchPage.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it('reports all-source failure instead of a successful empty search in both formats', async () => {
    fetchPage.mockRejectedValue(new Error('upstream unavailable'));
    const json = await jsonSearch(request());
    expect(await json.json()).toMatchObject({
      results: [],
      partial: true,
      outcome: 'unavailable',
      summary: { failedPages: 1, failedSources: 1 },
    });
    const stream = await streamSearch(request());
    expect(stream.headers.get('Cache-Control')).toContain('private, no-store');
    expect(await stream.text()).toContain('"outcome":"unavailable"');
  });

  it('preserves a successful empty response as complete', async () => {
    fetchPage.mockResolvedValue({ results: [], pageCount: 1 });
    const json = await jsonSearch(request());
    expect(await json.json()).toMatchObject({
      results: [],
      partial: false,
      outcome: 'complete',
    });
    const stream = await streamSearch(request());
    expect(await stream.text()).toContain('"outcome":"complete"');
  });

  it('reports a configuration-level timeout consistently before the route deadline', async () => {
    const error = new Error('configuration deadline');
    error.name = 'TimeoutError';
    loadConfig.mockRejectedValue(error);
    expect((await jsonSearch(request())).status).toBe(504);
    expect((await streamSearch(request())).status).toBe(504);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it.each([jsonSearch, streamSearch])(
    'includes cold configuration in the request deadline',
    async (handler) => {
      jest.useFakeTimers();
      loadConfig.mockImplementation(
        (signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            });
          })
      );
      const pending = handler(request());
      jest.advanceTimersByTime(SEARCH_DEADLINE_MS);
      const response = await pending;
      expect(response.status).toBe(504);
      expect(fetchPage).not.toHaveBeenCalled();
      jest.runAllTicks();
      expect(jest.getTimerCount()).toBe(0);
    }
  );

  it('accounts for failed later pages while keeping the first SSE batch', async () => {
    fetchPage.mockImplementation(async (_site, _query, page) => {
      if (page === 2) throw new Error('page 2 failed');
      return {
        results: [
          {
            id: '1',
            source: 'a',
            title: 'test',
            source_name: 'a',
            year: '',
            poster: '',
            episodes: [],
          },
        ],
        pageCount: 2,
      };
    });
    const response = await streamSearch(request());
    const body = await response.text();
    expect(body).toContain('"id":"1"');
    expect(body).toContain('"partial":true');
    expect(body).toContain('"failedPages":1');
    expect(body).toContain('"successfulPages":1');
  });
});
