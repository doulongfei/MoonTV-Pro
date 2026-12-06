/** @jest-environment node */
/* eslint-env jest */

import { parseHlsUrlsFromText, parsePlaySources } from '../play-source';

describe('play source parsing', () => {
  it('preserves signed query strings and source episode labels verbatim', () => {
    const url =
      'https://media.example/01/index.m3u8?token=a%2Fb%3D&expires=1800000000&key=$value';
    const result = parsePlaySources(`第01集$${url}`, 'hls-main');
    expect(result).toMatchObject({
      episodes: [url],
      episode_titles: ['第01集'],
      play_source: 'hls-main',
    });
  });

  it('selects one HLS group instead of mixing other players and episode orders', () => {
    const result = parsePlaySources(
      '正片$https://player.example/watch/1$$$第1集$https://cdn.example/1.m3u8?a=1#第2集$https://cdn.example/2.m3u8#重复$https://cdn.example/2.m3u8$$$其他剪辑$https://other.example/1.m3u8',
      'iframe$$$hls-main$$$hls-alternate'
    );
    expect(result.episodes).toEqual([
      'https://cdn.example/1.m3u8?a=1',
      'https://cdn.example/2.m3u8',
    ]);
    expect(result.episode_titles).toEqual(['第1集', '第2集']);
    expect(result.play_source).toBe('hls-main');
  });

  it('does not interpret a dollar in a bare URL as an episode-name delimiter', () => {
    const url = 'https://cdn.example/index.m3u8?signature=$ab%23cd';
    expect(parsePlaySources(url).episodes).toEqual([url]);
  });

  it('accepts nullable upstream play fields without losing a valid URL', () => {
    const url = 'https://cdn.example/1.m3u8?token=keep%2Bthis';
    expect(parsePlaySources(`第1集$${url}`, null)).toMatchObject({
      episodes: [url],
      episode_titles: ['第1集'],
    });
    expect(parsePlaySources(null, null)).toEqual({
      episodes: [],
      episode_titles: [],
    });
  });

  it('preserves direct HTTP media compatibility and rejects executable/relative URLs', () => {
    expect(
      parsePlaySources('正片$https://cdn.example/video.mp4?t=1').episodes
    ).toEqual(['https://cdn.example/video.mp4?t=1']);
    expect(
      parsePlaySources('A$javascript:alert(1)#B$/relative.m3u8').episodes
    ).toEqual([]);
    expect(parsePlaySources().episodes).toEqual([]);
  });

  it('extracts signed HTML/escaped JSON HLS URLs without inventing episode labels', () => {
    const result = parseHlsUrlsFromText(
      String.raw`<script>{"play":"第1集$https:\/\/cdn.example\/1.m3u8?token=abc&amp;x=2#第2集$https://cdn.example/2.m3u8"}</script>`
    );
    expect(result.episodes).toEqual([
      'https://cdn.example/1.m3u8?token=abc&x=2',
      'https://cdn.example/2.m3u8',
    ]);
    expect(result.episode_titles).toEqual(['', '']);
  });

  it('does not reinterpret XML-decoded text or CDATA as HTML entities or escaped JSON', () => {
    const url = 'https://cdn.example/1.m3u8?token=a%2Fb%26c&amp;literal=1';
    expect(
      parsePlaySources(`正片$${url}`, 'hls', { decodeEntities: false }).episodes
    ).toEqual([url]);
    expect(
      parseHlsUrlsFromText(url, { decodeEntities: false }).episodes
    ).toEqual([url]);
    expect(parsePlaySources(`正片$${url}`, 'hls').episodes).toEqual([
      'https://cdn.example/1.m3u8?token=a%2Fb%26c&literal=1',
    ]);
  });
});
