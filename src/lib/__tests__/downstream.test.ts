/** @jest-environment node */
/* eslint-env jest */
import {
  getDetailFromApi,
  searchFromApi,
  searchPageFromApi,
} from '../downstream';

jest.mock('../config', () => ({
  API_CONFIG: {
    search: {
      path: '?ac=videolist&wd=',
      pagePath: '?ac=videolist&wd={query}&pg={page}',
      headers: {},
    },
    detail: { path: '?ac=videolist&ids=', headers: {} },
  },
  getConfig: async () => ({ SiteConfig: { SearchDownstreamMaxPage: 3 } }),
}));
jest.mock('../utils', () => ({ cleanHtmlTags: (text: string) => text }));

const originalFetch = global.fetch;
const site = {
  key: 'example',
  name: 'Example',
  api: 'https://api.example/vod',
};
const item = {
  vod_id: 123,
  vod_name: 'Example Movie',
  vod_pic: '',
  vod_year: '2026',
  vod_play_from: 'iframe$$$hls',
  vod_play_url:
    '正片$https://player.example/123$$$第1集$https://cdn.example/1.m3u8?token=a%2Fb&expires=1800000000#第2集$https://cdn.example/2.m3u8',
};
const jsonResponse = (data: unknown): Response =>
  ({
    ok: true,
    text: async () => JSON.stringify(data),
  } as Response);

describe('downstream metadata boundary', () => {
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('uses the same complete episode URLs and labels for search and detail', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({ list: [item], pagecount: 1 })
    );
    const page = await searchPageFromApi(site, 'parsing', 1, {
      cacheScope: 'parse-test',
    });
    const detail = await getDetailFromApi(site, '123', {
      cacheScope: 'parse-test',
    });
    expect(page.results[0]).toEqual(detail);
    expect(detail.episodes[0]).toBe(
      'https://cdn.example/1.m3u8?token=a%2Fb&expires=1800000000'
    );
    expect(detail.episode_titles).toEqual(['第1集', '第2集']);
    expect(detail.play_source).toBe('hls');
  });

  it('does not reuse metadata after the allowed source scope or endpoint changes', async () => {
    const plainItem = {
      ...item,
      vod_play_url: '正片$https://cdn.example/plain.m3u8',
    };
    global.fetch = jest.fn(async () => jsonResponse({ list: [plainItem] }));
    await searchPageFromApi(site, 'scope-check', 1, {
      cacheScope: 'allowed-a',
    });
    await searchPageFromApi(site, 'scope-check', 1, {
      cacheScope: 'allowed-a',
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    await searchPageFromApi(site, 'scope-check', 1, {
      cacheScope: 'allowed-b',
    });
    await searchPageFromApi(
      { ...site, api: 'https://new-api.example/vod' },
      'scope-check',
      1,
      { cacheScope: 'allowed-b' }
    );
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('keeps the first page when a later page fails instead of discarding the source', async () => {
    global.fetch = jest.fn(async (_url, _init) => {
      if (String(_url).includes('pg=2'))
        return { ok: false, status: 503 } as Response;
      return jsonResponse({ list: [item], pagecount: 2 });
    });
    const results = await searchFromApi(site, 'partial-pages', {
      maxPages: 2,
      cacheScope: 'partial-test',
    });
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('123');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
