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
jest.mock('../sources/safe-fetch', () => ({
  safeFetchText: async (
    url: string,
    options: { headers: Record<string, string>; signal: AbortSignal }
  ) => {
    const { fetchTextWithTimeout } = jest.requireActual('../request-control');
    return {
      text: await fetchTextWithTimeout(url, options.headers, options.signal),
      status: 200,
    };
  },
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

  it('searches and reads XML detail through the same group/URL contract without rewriting configured format parameters', async () => {
    const signed = 'https://a.example/1.m3u8?token=A%2FB%26C&amp;literal=1&n=2';
    const xml = `<rss><list pagecount="2"><video><id>123</id><name>XML 影片</name><year>2026</year><dl>
      <dd flag="主线">第1集$https://a.example/1.m3u8?token=A%2FB%26C&amp;amp;literal=1&amp;n=2</dd>
      <dd from="备用"><![CDATA[第1集$https://b.example/1.m3u8?sig=keep%2Bthis&amp;literal=2]]></dd>
      </dl></video></list></rss>`;
    global.fetch = jest.fn(
      async () => ({ ok: true, text: async () => xml } as Response)
    );
    const xmlSite = { ...site, api: `${site.api}?at=xml&token=keep%2Fthis` };
    const page = await searchPageFromApi(xmlSite, 'XML test', 2, {
      cacheScope: 'xml-roundtrip',
    });
    const detail = await getDetailFromApi(xmlSite, '123', {
      cacheScope: 'xml-roundtrip',
    });
    expect(page.pageCount).toBe(2);
    expect(page.results[0]).toEqual(detail);
    expect(detail.episodes).toEqual([signed]);
    expect(detail.play_groups?.map((group) => group.episodes[0])).toEqual([
      signed,
      'https://b.example/1.m3u8?sig=keep%2Bthis&amp;literal=2',
    ]);
    const url = new URL(String(jest.mocked(global.fetch).mock.calls[0][0]));
    expect(url.searchParams.get('at')).toBe('xml');
    expect(url.searchParams.get('token')).toBe('keep/this');
    expect(url.searchParams.get('pg')).toBe('2');
  });

  it('does not reinterpret a mismatched XML film ID or a filtered unidentified multi-item response', async () => {
    const bodies = [
      '<video><id>other</id><name>Other</name></video>',
      '<video><id>bad/id</id><name>Invalid</name></video><video><name>Unidentified</name></video>',
    ];
    for (let index = 0; index < bodies.length; index++) {
      const body = bodies[index];
      global.fetch = jest.fn(
        async () =>
          ({
            ok: true,
            text: async () => `<rss><list>${body}</list></rss>`,
          } as Response)
      );
      await expect(
        getDetailFromApi(site, '123', { cacheScope: `xml-identity-${index}` })
      ).rejects.toThrow('获取到的详情内容无效');
    }
  });

  it('stops after an unsafe XML document instead of making a configured HTML fallback request', async () => {
    global.fetch = jest.fn(
      async () =>
        ({
          ok: true,
          text: async () =>
            '<!DOCTYPE rss SYSTEM "https://private.invalid/entity"><rss><list/></rss>',
        } as Response)
    );
    await expect(
      getDetailFromApi({ ...site, detail: 'https://html.example' }, '123', {
        cacheScope: 'xml-no-entity-or-fallback',
      })
    ).rejects.toThrow('DTD');
    expect(global.fetch).toHaveBeenCalledTimes(1);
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

  it('falls back to content URLs when upstream play fields are explicitly null', async () => {
    const url = 'https://cdn.example/fallback.m3u8?signature=a%2Fb';
    global.fetch = jest.fn(async () =>
      jsonResponse({
        list: [
          {
            ...item,
            vod_play_url: null,
            vod_play_from: null,
            vod_content: url,
          },
        ],
      })
    );
    const page = await searchPageFromApi(site, 'nullable-play-fields', 1, {
      cacheScope: 'null-play-fields',
    });
    const detail = await getDetailFromApi(site, '123', {
      cacheScope: 'null-play-fields',
    });
    expect(page.results[0]).toEqual(detail);
    expect(detail.episodes).toEqual([url]);
  });

  it.each([undefined, null])(
    'uses the requested detail ID for a single result with ID %s',
    async (vod_id) => {
      global.fetch = jest.fn(async () =>
        jsonResponse({ list: [{ ...item, vod_id }] })
      );
      const detail = await getDetailFromApi(site, 'authorized-id', {
        cacheScope: `detail-missing-id-${String(vod_id)}`,
      });
      expect(detail.id).toBe('authorized-id');
      expect(detail.episodes).toHaveLength(2);
      expect(detail.episode_titles).toEqual(['第1集', '第2集']);
    }
  );

  it('prefers the exact requested ID over an earlier playable unidentified result', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({
        list: [
          {
            ...item,
            vod_id: undefined,
            vod_name: 'Unrelated Movie',
            vod_play_url: '正片$https://cdn.example/wrong.m3u8',
          },
          { ...item, vod_name: 'Requested Movie' },
        ],
      })
    );
    const detail = await getDetailFromApi(site, '123', {
      cacheScope: 'detail-exact-id-priority',
    });
    expect(detail.id).toBe('123');
    expect(detail.title).toBe('Requested Movie');
    expect(detail.episodes[0]).toBe(
      'https://cdn.example/1.m3u8?token=a%2Fb&expires=1800000000'
    );
  });

  it('does not relabel a single result with an explicitly different ID', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({ list: [{ ...item, vod_id: 456 }] })
    );
    await expect(
      getDetailFromApi(site, '123', { cacheScope: 'detail-mismatched-id' })
    ).rejects.toThrow('获取到的详情内容无效');
  });

  it('does not guess which of several unidentified detail results was requested', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({
        list: [
          { ...item, vod_id: undefined, vod_name: 'First Movie' },
          { ...item, vod_id: null, vod_name: 'Second Movie' },
        ],
      })
    );
    await expect(
      getDetailFromApi(site, '123', { cacheScope: 'detail-ambiguous-ids' })
    ).rejects.toThrow('获取到的详情内容无效');
  });

  it('does not treat a filtered malformed response as an unambiguous unidentified detail', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({ list: [null, { ...item, vod_id: undefined }] })
    );
    await expect(
      getDetailFromApi(site, '123', {
        cacheScope: 'detail-filtered-ambiguous-id',
      })
    ).rejects.toThrow('获取到的详情内容无效');
  });

  it('handles invalid optional metadata fields without crashing otherwise valid results', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({
        list: [
          {
            ...item,
            vod_year: { toString: {} },
            vod_pic: {},
            vod_content: [],
          },
        ],
      })
    );
    const page = await searchPageFromApi(site, 'malformed-optional-fields', 1, {
      cacheScope: 'malformed-optional-fields',
    });
    expect(page.results[0]).toMatchObject({
      year: 'unknown',
      poster: '',
      desc: '',
    });
    expect(page.results[0].episodes).toHaveLength(2);
  });

  it('does not offer search entries without a usable source ID', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({
        list: [
          ...[undefined, null, '', ' ', {}, 'invalid/id'].map((vod_id) => ({
            ...item,
            vod_id,
          })),
          item,
          { ...item, vod_id: 'episode-123_a' },
        ],
      })
    );
    const page = await searchPageFromApi(site, 'usable-search-ids', 1, {
      cacheScope: 'search-missing-id',
    });
    expect(page.results.map((result) => result.id)).toEqual([
      '123',
      'episode-123_a',
    ]);
  });

  it('uses playable JSON detail without requesting a configured HTML page', async () => {
    global.fetch = jest.fn(async () => jsonResponse({ list: [item] }));
    const detail = await getDetailFromApi(
      { ...site, detail: 'https://legacy.example' },
      '123',
      { cacheScope: 'json-before-html' }
    );
    expect(detail.episodes).toHaveLength(2);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(String(jest.mocked(global.fetch).mock.calls[0][0])).toBe(
      'https://api.example/vod?ac=videolist&ids=123'
    );
  });

  it.each(['empty', 'unsupported'])(
    'keeps the configured HTML fallback when JSON detail is %s',
    async (responseType) => {
      const url = 'https://cdn.example/legacy.m3u8?token=still%2Bcomplete';
      global.fetch = jest.fn(async (requestUrl) => {
        if (String(requestUrl).startsWith(site.api)) {
          return responseType === 'empty'
            ? jsonResponse({
                list: [{ ...item, vod_play_url: null, vod_content: '' }],
              })
            : ({
                ok: true,
                text: async () => '<rss><list /></rss>',
              } as Response);
        }
        return {
          ok: true,
          text: async () => `<h1>Example Movie</h1><a href="${url}">第1集</a>`,
        } as Response;
      });
      const detail = await getDetailFromApi(
        { ...site, detail: 'https://legacy.example' },
        '123',
        { cacheScope: `html-fallback-${responseType}` }
      );
      expect(detail.id).toBe('123');
      expect(detail.episodes).toEqual([url]);
      expect(
        jest.mocked(global.fetch).mock.calls.map(([url]) => String(url))
      ).toEqual([
        'https://api.example/vod?ac=videolist&ids=123',
        'https://legacy.example/index.php/vod/detail/id/123.html',
      ]);
    }
  );

  it('rejects an HTML verification page instead of returning empty playback success', async () => {
    global.fetch = jest.fn(async (requestUrl) =>
      String(requestUrl).startsWith(site.api)
        ? jsonResponse({
            list: [{ ...item, vod_play_url: null, vod_content: '' }],
          })
        : ({
            ok: true,
            text: async () =>
              '<html><title>Verify Yourself</title><form>Verification required</form></html>',
          } as Response)
    );
    await expect(
      getDetailFromApi({ ...site, detail: 'https://legacy.example' }, '123', {
        cacheScope: 'html-verification',
      })
    ).rejects.toThrow('详情页未提供可播放地址');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('does not request an alternate page after the API rejects access', async () => {
    global.fetch = jest.fn(
      async () => ({ ok: false, status: 403 } as Response)
    );
    await expect(
      getDetailFromApi({ ...site, detail: 'https://legacy.example' }, '123', {
        cacheScope: 'api-access-denied',
      })
    ).rejects.toThrow('403');
    expect(global.fetch).toHaveBeenCalledTimes(1);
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

  it('bypasses retained detail metadata when a user explicitly retries', async () => {
    let address = 'https://cdn.example/old.m3u8';
    global.fetch = jest.fn(async () =>
      jsonResponse({
        list: [{ ...item, vod_play_url: `正片$${address}` }],
      })
    );
    const options = { cacheScope: 'fresh-detail-regression' };
    expect((await getDetailFromApi(site, '123', options)).episodes).toEqual([
      address,
    ]);
    address = 'https://cdn.example/refreshed.m3u8';
    expect((await getDetailFromApi(site, '123', options)).episodes).toEqual([
      'https://cdn.example/old.m3u8',
    ]);
    expect(
      (await getDetailFromApi(site, '123', { ...options, fresh: true }))
        .episodes
    ).toEqual([address]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
