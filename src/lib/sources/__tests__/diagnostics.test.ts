/** @jest-environment node */
import { diagnoseSource } from '../diagnostics';

const mockFetch = jest.fn();
jest.mock('../safe-fetch', () => ({
  ...jest.requireActual('../safe-fetch'),
  safeFetchText: (...args: unknown[]) => mockFetch(...args),
}));
const item = {
  vod_id: 1,
  vod_name: '测试影片',
  vod_play_from: 'hls$$$mp4',
  vod_play_url:
    '第一集$https://media.example.com/one.m3u8$$$第一集$https://media.example.com/one.mp4',
};
beforeEach(() => {
  mockFetch.mockReset();
});
test('HTTP 200 HTML is not reported as compatible', async () => {
  mockFetch.mockResolvedValue({ text: '<html>login</html>', elapsedMs: 12 });
  const result = await diagnoseSource({
    api: 'https://video.example.com/api',
    version: 2,
  });
  expect(result.status).toBe('failed');
  expect(
    result.stages.find((entry) => entry.stage === 'protocol')?.status
  ).toBe('failed');
});
test('passing protocol/search/detail evidence still labels browser playback unverified', async () => {
  mockFetch.mockResolvedValue({
    text: JSON.stringify({ list: [item] }),
    elapsedMs: 12,
  });
  const result = await diagnoseSource({
    api: 'https://video.example.com/api?token=secret',
    version: 2,
  });
  expect(result).toMatchObject({
    status: 'passed',
    version: 2,
    playbackVerified: false,
    sampleCount: 1,
    protocol: 'maccms-json',
  });
  expect(result.stages.find((entry) => entry.stage === 'media')?.status).toBe(
    'unknown'
  );
  expect(new URL(mockFetch.mock.calls[1][0]).searchParams.get('token')).toBe(
    'secret'
  );
});
test('empty data is inconclusive and does not qualify a new source for automatic activation', async () => {
  mockFetch.mockResolvedValue({ text: '{"list":[]}', elapsedMs: 12 });
  expect(
    (await diagnoseSource({ api: 'https://video.example.com/api', version: 1 }))
      .status
  ).toBe('unknown');
});

test('reports the actual XML protocol and preserves the distinction between metadata and browser playback', async () => {
  mockFetch.mockResolvedValue({
    text: '<rss version="5.1"><list pagecount="1"><video><id>001</id><name>XML 影片</name><dl><dd from="hls"><![CDATA[第1集$https://media.example.com/one.m3u8?token=keep%2Bthis&amp;literal=1]]></dd></dl></video></list></rss>',
    elapsedMs: 12,
  });
  const result = await diagnoseSource({
    api: 'https://video.example.com/api?at=xml',
    version: 3,
  });
  expect(result).toMatchObject({
    status: 'passed',
    protocol: 'maccms-xml',
    playbackVerified: false,
  });
  expect(
    result.stages.find((stage) => stage.stage === 'protocol')?.message
  ).toContain('MacCMS XML');
  expect(result.stages.find((stage) => stage.stage === 'media')?.status).toBe(
    'unknown'
  );
  expect(mockFetch).toHaveBeenCalledTimes(3);
  expect(new URL(mockFetch.mock.calls[2][0]).searchParams.get('ids')).toBe(
    '001'
  );
});

test('does not continue diagnosis after prohibited XML declarations', async () => {
  mockFetch.mockResolvedValue({
    text: '<!DOCTYPE rss SYSTEM "file:///etc/passwd"><rss><list/></rss>',
    elapsedMs: 5,
  });
  const result = await diagnoseSource({
    api: 'https://video.example.com/api?at=xml',
    version: 1,
  });
  expect(result.status).toBe('failed');
  expect(
    result.stages.find((stage) => stage.stage === 'protocol')?.status
  ).toBe('failed');
  expect(result.protocol).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
