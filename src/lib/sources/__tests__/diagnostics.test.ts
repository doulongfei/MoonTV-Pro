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
