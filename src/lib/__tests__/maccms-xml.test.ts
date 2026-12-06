/** @jest-environment node */
/* eslint-env jest */
import { parseMacCmsResponse } from '../maccms';
import { MACCMS_XML_LIMITS } from '../maccms-xml';
import { parsePlaySources } from '../play-source';

const wrap = (body: string) =>
  `<rss version="5.1"><list pagecount="3">${body}</list></rss>`;
const video = (body = '') =>
  `<video><id>001</id><name><![CDATA[风与海 & 故事]]></name>${body}</video>`;

describe('bounded MacCMS XML adapter', () => {
  it('maps official RSS fields and preserves independent flag/from playback groups', () => {
    const parsed =
      parseMacCmsResponse(`\ufeff<?xml version="1.0" encoding="UTF-8"?>
      <rss version="5.0"><list page="1" pagecount="3" pagesize="20">
        ${video(`<pic>https://images.example/a.jpg?x=1&amp;y=2</pic><year>2026</year>
          <type>剧情</type><type>_9</type><des><![CDATA[<p>简介与故事</p>]]></des>
          <dl><dd flag="主线"><![CDATA[第1集$https://a.example/1.m3u8?sig=a%2Fb&n=1#第2集$https://a.example/2.m3u8]]></dd>
          <dd from="备用"><![CDATA[EP02$https://b.example/2.m3u8]]></dd></dl>`)}
        <video><id>002</id><name>第二部</name></video>
      </list><class><ty id="1">剧情</ty></class></rss>`);
    expect(parsed).toMatchObject({
      format: 'xml',
      pagecount: '3',
      list: [
        {
          vod_id: '001',
          vod_name: '风与海 & 故事',
          vod_pic: 'https://images.example/a.jpg?x=1&y=2',
          vod_year: '2026',
          type_name: '剧情',
          vod_content: '<p>简介与故事</p>',
          vod_play_from: '主线$$$备用',
        },
        { vod_id: '002', vod_name: '第二部' },
      ],
    });
    const item = parsed.list[0];
    const play = parsePlaySources(item.vod_play_url, item.vod_play_from, {
      decodeEntities: false,
    });
    expect(play.episode_titles).toEqual(['第1集', '第2集']);
    expect(
      play.play_groups?.map((group) => [group.name, group.episode_titles])
    ).toEqual([
      ['主线', ['第1集', '第2集']],
      ['备用', ['EP02']],
    ]);
  });

  it('applies XML entity decoding once and leaves CDATA and signed percent escapes unchanged', () => {
    const parsed = parseMacCmsResponse(
      wrap(
        video(`<dl>
      <dd flag="text">正片$https://a.example/1.m3u8?sig=A%2FB%26C&amp;amp;literal=1&amp;n=2</dd>
      <dd flag="cdata"><![CDATA[正片$https://b.example/1.m3u8?sig=A%2FB%26C&amp;literal=1&n=2]]></dd>
    </dl>`)
      )
    );
    const item = parsed.list[0];
    const play = parsePlaySources(item.vod_play_url, item.vod_play_from, {
      decodeEntities: false,
    });
    expect(play.play_groups?.map((group) => group.episodes[0])).toEqual([
      'https://a.example/1.m3u8?sig=A%2FB%26C&amp;literal=1&n=2',
      'https://b.example/1.m3u8?sig=A%2FB%26C&amp;literal=1&n=2',
    ]);
  });

  it('accepts an empty RSS list without declaring usable playback', () => {
    expect(parseMacCmsResponse('<rss><list pagecount="0" /></rss>')).toEqual({
      format: 'xml',
      list: [],
      pagecount: '0',
    });
  });

  it('keeps invalid-entry evidence for the downstream exact-detail identity rule', () => {
    const parsed = parseMacCmsResponse(
      wrap(
        '<video><id>wrong/id</id><name>坏条目</name></video><video><name>缺少编号</name></video>'
      )
    );
    expect(parsed).toMatchObject({
      discardedItems: 1,
      list: [{ vod_name: '缺少编号' }],
    });
  });

  it.each([
    '<html><body>登录或验证</body></html>',
    '<rss><channel><title>新闻订阅</title></channel></rss>',
    '<rss><list/><list/></rss>',
    '<rss><list pagecount="1" pagecount="99"/></rss>',
    '<rss><list></rss>',
    '<rss><list/></rss><rss><list/></rss>',
    wrap(video('<id>different</id>')),
    wrap(video('<dl><dd flag="a"><b>not a URL</b></dd></dl>')),
    wrap('<video><id>1</id><name><b>nested name</b></name></video>'),
    wrap(video('<dl><dd flag="a" from="b">https://a.example/1.m3u8</dd></dl>')),
    wrap(video('<dl><dd flag="a" flag="b">https://a.example/1.m3u8</dd></dl>')),
    wrap(video('<dl><dd flag="a$$$b">https://a.example/1.m3u8</dd></dl>')),
    '<rss xmlns="urn:other"><list/></rss>',
    '<x:rss xmlns:x="urn:other"><x:list/></x:rss>',
  ])(
    'rejects malformed or unrelated XML instead of guessing a playable document: %s',
    (xml) => {
      expect(() => parseMacCmsResponse(xml)).toThrow();
    }
  );

  it.each([
    '<!DOCTYPE rss SYSTEM "file:///etc/passwd"><rss><list/></rss>',
    '<!DOCTYPE rss SYSTEM "https://private.invalid/dtd"><rss><list/></rss>',
    '<!DOCTYPE rss [<!ENTITY secret SYSTEM "file:///etc/passwd">]><rss><list/></rss>',
    '<!DOCTYPE rss [<!ENTITY a "hello"><!ENTITY b "&a;&a;&a;&a;">]><rss><list/></rss>',
    '<!ENTITY secret SYSTEM "file:///etc/passwd"><rss><list/></rss>',
    '<?xml-stylesheet href="https://private.invalid/style"?><rss><list/></rss>',
    wrap('<video><id>1</id><name>&unknown;</name></video>'),
    wrap('<video><id>1</id><name>&#0;</name></video>'),
    wrap('<video><id>1</id><name>&#xD800;</name></video>'),
  ])(
    'refuses declarations, external resolution and invalid entities: %s',
    (xml) => {
      expect(() => parseMacCmsResponse(xml)).toThrow();
    }
  );

  it.each(['GBK', 'UTF-16', 'ISO-8859-1'])(
    'rejects declared encoding %s',
    (encoding) => {
      expect(() =>
        parseMacCmsResponse(
          `<?xml version="1.0" encoding="${encoding}"?><rss><list/></rss>`
        )
      ).toThrow('UTF-8');
    }
  );

  it('enforces byte, depth, node, video, group, field and attribute budgets before materializing oversized data', () => {
    expect(() =>
      parseMacCmsResponse(
        `<rss><list/>${' '.repeat(MACCMS_XML_LIMITS.bytes)}</rss>`
      )
    ).toThrow('2 MB');
    expect(() =>
      parseMacCmsResponse(
        wrap(video(`<extra>${'<x>'.repeat(20)}${'</x>'.repeat(20)}</extra>`))
      )
    ).toThrow('嵌套');
    expect(() =>
      parseMacCmsResponse(
        wrap(video(`<extra>${'<x/>'.repeat(MACCMS_XML_LIMITS.nodes)}</extra>`))
      )
    ).toThrow('节点');
    expect(() =>
      parseMacCmsResponse(wrap(video().repeat(MACCMS_XML_LIMITS.videos + 1)))
    ).toThrow('影片数量');
    expect(() =>
      parseMacCmsResponse(
        wrap(
          video(
            `<dl>${'<dd flag="a">https://a.example/1.m3u8</dd>'.repeat(
              MACCMS_XML_LIMITS.groupsPerVideo + 1
            )}</dl>`
          )
        )
      )
    ).toThrow('播放组数量');
    expect(() =>
      parseMacCmsResponse(
        wrap(
          video(`<des>${'a'.repeat(MACCMS_XML_LIMITS.textLength + 1)}</des>`)
        )
      )
    ).toThrow('字段长度');
    expect(() =>
      parseMacCmsResponse(
        `<rss ${Array.from(
          { length: MACCMS_XML_LIMITS.attributes + 1 },
          (_, index) => `a${index}="x"`
        ).join(' ')}><list/></rss>`
      )
    ).toThrow('属性数量');
  });

  it('keeps large CDATA segments intact across parser text flushes', () => {
    const description = 'a'.repeat(70000) + '尾部';
    const parsed = parseMacCmsResponse(
      wrap(video(`<des><![CDATA[${description}]]></des>`))
    );
    expect(parsed.list[0].vod_content).toBe(description);
  });
});
