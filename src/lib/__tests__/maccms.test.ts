/** @jest-environment node */
/* eslint-env jest */
import { buildMacCmsUrl, parseMacCmsResponse } from '../maccms';

describe('MacCMS JSON contract', () => {
  it('preserves existing API parameters while replacing request-specific parameters once', () => {
    const url = new URL(
      buildMacCmsUrl(
        'https://api.example/vod?token=a%2Fb&ac=old&ids=wrong&wd=old#fragment',
        { query: '风与海 + 第二季', page: 2 }
      )
    );
    expect(url.searchParams.get('token')).toBe('a/b');
    expect(url.searchParams.getAll('ac')).toEqual(['videolist']);
    expect(url.searchParams.get('wd')).toBe('风与海 + 第二季');
    expect(url.searchParams.get('pg')).toBe('2');
    expect(url.searchParams.has('ids')).toBe(false);
    expect(url.hash).toBe('');
    const detail = new URL(buildMacCmsUrl(url.toString(), { id: 'film-1' }));
    expect(detail.searchParams.get('ids')).toBe('film-1');
    expect(detail.searchParams.has('wd')).toBe(false);
    expect(detail.searchParams.has('pg')).toBe(false);
  });

  it.each(['<rss/>', '<html>verify</html>', '{}', 'null', '[]', '{"list":{}}'])(
    'rejects a 200 payload that does not contain a JSON CMS list: %s',
    (text) => {
      expect(() => parseMacCmsResponse(text)).toThrow();
    }
  );

  it('accepts an intentionally empty JSON list and a BOM without claiming video playability', () => {
    expect(parseMacCmsResponse('\ufeff{"list":[],"pagecount":1}')).toEqual({
      list: [],
      pagecount: 1,
      format: 'json',
    });
  });

  it.each([
    '<!DOCTYPE html><html><body>Home</body></html>',
    '\ufeff<!-- cached -->\n<html lang="zh"><body>Sign in</body></html>',
    '<?xml version="1.0"?><!DOCTYPE html><html><body>Home</body></html>',
  ])(
    'explains HTML responses without reporting them as unsafe XML: %s',
    (text) => {
      expect(() => parseMacCmsResponse(text)).toThrow('接口返回了 HTML 网页');
    }
  );

  it('continues to reject a real XML DTD and accepts HTML inside a video description', () => {
    expect(() =>
      parseMacCmsResponse(
        '<!DOCTYPE rss SYSTEM "https://example.com/feed.dtd"><rss><list/></rss>'
      )
    ).toThrow('DTD');
    expect(
      parseMacCmsResponse(
        '{"list":[{"vod_id":"1","vod_name":"Title","vod_content":"<html>description</html>"}]}'
      ).list[0].vod_id
    ).toBe('1');
  });

  it('filters malformed entries and normalizes optional fields before any consumer reads them', () => {
    const result = parseMacCmsResponse(
      JSON.stringify({
        list: [
          null,
          7,
          [],
          { vod_name: 99 },
          { vod_name: 'Wrong ID', vod_id: {} },
          {
            vod_id: 'film-1',
            vod_name: 'Valid',
            vod_year: 2026,
            vod_douban_id: '123',
            vod_play_url: {},
            vod_pic: [],
            vod_content: { toString: {} },
          },
        ],
        pagecount: { toString: {} },
      })
    );
    expect(result).toEqual({
      list: [
        {
          vod_id: 'film-1',
          vod_name: 'Valid',
          vod_year: '2026',
          vod_douban_id: 123,
        },
      ],
      discardedItems: 5,
      format: 'json',
    });
  });

  it('reports a nonempty malformed list as a protocol failure, not an empty successful search', () => {
    expect(() => parseMacCmsResponse('{"list":[null,{},false]}')).toThrow(
      '接口兼容'
    );
  });

  it('keeps genuinely missing IDs for the single-detail compatibility rule', () => {
    expect(
      parseMacCmsResponse('{"list":[{"vod_name":"Legacy detail"}]}')
    ).toEqual({
      list: [{ vod_name: 'Legacy detail' }],
      format: 'json',
    });
  });

  it.each(['javascript:alert(1)', 'https://user:secret@example.com/api'])(
    'rejects unsupported metadata URL %s',
    (endpoint) => {
      expect(() => buildMacCmsUrl(endpoint, { id: '1' })).toThrow();
    }
  );
});
