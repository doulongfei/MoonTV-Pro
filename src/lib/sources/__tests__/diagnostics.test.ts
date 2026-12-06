/** @jest-environment node */
import { API_CONFIG } from '@/lib/config';

import { diagnoseSource, SOURCE_DIAGNOSTIC_LIMITS } from '../diagnostics';
import { SourceFetchError } from '../safe-fetch';

jest.mock('@/lib/config', () => ({
  API_CONFIG: {
    search: { headers: { 'User-Agent': 'playback-search' } },
    detail: { headers: { 'User-Agent': 'playback-detail' } },
  },
}));

const mockFetch = jest.fn();
const { setImmediate: realSetImmediate } =
  jest.requireActual<typeof import('timers')>('timers');
const settleRequests = () =>
  new Promise<void>((resolve) => realSetImmediate(resolve));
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
afterEach(() => {
  jest.useRealTimers();
});
const payload = (list: unknown[]) => ({
  text: JSON.stringify({ list }),
  elapsedMs: 12,
  status: 200,
});
const source = { api: 'https://video.example.com/api', version: 1 };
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

test.each([undefined, null])(
  'accepts a single detail with omitted ID %s using the same rule as playback',
  async (vod_id) => {
    mockFetch
      .mockResolvedValueOnce(payload([item]))
      .mockResolvedValueOnce(payload([item]))
      .mockResolvedValueOnce(payload([{ ...item, vod_id }]));
    const result = await diagnoseSource(source);
    expect(result.status).toBe('passed');
    expect(result.playbackVerified).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  }
);

test('accepts content-only HLS metadata and uses the playback request headers', async () => {
  mockFetch
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce(
      payload([
        {
          ...item,
          vod_play_url: null,
          vod_play_from: null,
          vod_content:
            'https://media.example.com/one.m3u8?signature=keep%2Bvalue&expires=123',
        },
      ])
    );
  const result = await diagnoseSource(source);
  expect(result.status).toBe('passed');
  expect(mockFetch.mock.calls.map(([, options]) => options.headers)).toEqual([
    API_CONFIG.search.headers,
    API_CONFIG.search.headers,
    API_CONFIG.detail.headers,
  ]);
  expect(mockFetch.mock.calls.every(([, options]) => options.signal)).toBe(
    true
  );
});

test.each(['empty', 'html-doctype'])(
  'uses only an explicitly configured HTML fallback for %s API detail',
  async (kind) => {
    mockFetch
      .mockResolvedValueOnce(payload([item]))
      .mockResolvedValueOnce(payload([item]))
      .mockResolvedValueOnce(
        kind === 'empty'
          ? payload([{ ...item, vod_play_url: null }])
          : {
              text: '<!DOCTYPE html><html><body>网页入口</body></html>',
              elapsedMs: 12,
              status: 200,
            }
      )
      .mockResolvedValueOnce({
        text: '<h1>测试影片</h1><a href="https://media.example.com/one.m3u8?token=keep%2Bthis">正片</a>',
        elapsedMs: 12,
        status: 200,
      });
    const result = await diagnoseSource({
      ...source,
      detail: 'https://legacy.example.com',
    });
    expect(result.status).toBe('passed');
    expect(result.playbackVerified).toBe(false);
    expect(
      result.stages.find((entry) => entry.stage === 'detail')?.message
    ).toContain('已配置的详情页兼容');
    expect(mockFetch.mock.calls[3][0]).toBe(
      'https://legacy.example.com/index.php/vod/detail/id/1.html'
    );
  }
);

test('never fetches configured HTML when JSON already supplies playable detail', async () => {
  mockFetch.mockResolvedValue(payload([item]));
  expect(
    (await diagnoseSource({ ...source, detail: 'https://legacy.example.com' }))
      .status
  ).toBe('passed');
  expect(mockFetch).toHaveBeenCalledTimes(3);
  expect(
    mockFetch.mock.calls.every(
      ([url]) => new URL(url).hostname === 'video.example.com'
    )
  ).toBe(true);
});

test('prioritizes the requested ID over an earlier unidentified playable film', async () => {
  mockFetch
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce(
      payload([
        {
          ...item,
          vod_id: null,
          vod_play_url: '正片$http://127.0.0.1/wrong.m3u8',
        },
        item,
      ])
    );
  expect((await diagnoseSource(source)).status).toBe('passed');
});

test.each([
  [{ ...item, vod_id: 2 }],
  [
    { ...item, vod_id: undefined },
    { ...item, vod_id: null },
  ],
  [null, { ...item, vod_id: undefined }],
])('does not approve ambiguous or mismatched detail %j', async (...entries) => {
  mockFetch
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce(payload(entries));
  const result = await diagnoseSource(source);
  expect(result.status).toBe('unknown');
  expect(result.message).toContain('详情内容无效');
  expect(mockFetch).toHaveBeenCalledTimes(3);
});

test('tries a second independent film when the first search is empty', async () => {
  const second = { ...item, vod_id: 2, vod_name: '另一部影片' };
  mockFetch
    .mockResolvedValueOnce(payload([item, second]))
    .mockResolvedValueOnce(payload([]))
    .mockResolvedValueOnce(payload([second]))
    .mockResolvedValueOnce(payload([second]));
  const result = await diagnoseSource(source);
  expect(result).toMatchObject({ status: 'passed', sampleCount: 2 });
  expect(new URL(mockFetch.mock.calls[2][0]).searchParams.get('wd')).toBe(
    second.vod_name
  );
  expect(new URL(mockFetch.mock.calls[3][0]).searchParams.get('ids')).toBe('2');
  expect(new Set(result.stages.map((entry) => entry.stage)).size).toBe(
    result.stages.length
  );
});

test('tries a second film after empty detail while skipping duplicate list IDs', async () => {
  const second = { ...item, vod_id: 2, vod_name: '另一部影片' };
  mockFetch
    .mockResolvedValueOnce(payload([item, { ...item }, second]))
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce(payload([{ ...item, vod_play_url: '' }]))
    .mockResolvedValueOnce(payload([second]));
  const result = await diagnoseSource(source);
  expect(result).toMatchObject({ status: 'passed', sampleCount: 2 });
  expect(new URL(mockFetch.mock.calls[3][0]).searchParams.get('ids')).toBe('2');
  expect(mockFetch).toHaveBeenCalledTimes(4);
});

test('bounds empty metadata and empty HTML fallback to three independent samples and eight requests', async () => {
  const samples = [1, 2, 3, 4].map((vod_id) => ({
    ...item,
    vod_id,
    vod_name: `影片 ${vod_id}`,
    vod_play_url: '',
  }));
  mockFetch.mockImplementation(async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'legacy.example.com')
      return { text: '<html>请完成验证</html>', elapsedMs: 12, status: 200 };
    const id = url.searchParams.get('ids');
    return payload(
      id ? samples.filter((entry) => String(entry.vod_id) === id) : samples
    );
  });
  const result = await diagnoseSource({
    ...source,
    detail: 'https://legacy.example.com',
  });
  expect(result).toMatchObject({ status: 'unknown', sampleCount: 3 });
  expect(mockFetch).toHaveBeenCalledTimes(SOURCE_DIAGNOSTIC_LIMITS.requests);
  expect(
    mockFetch.mock.calls.map(([input]) =>
      new URL(input).searchParams.get('ids')
    )
  ).not.toContain('4');
});

test.each([401, 403, 429])(
  'stops search HTTP %s without changing sample or request action',
  async (status) => {
    mockFetch
      .mockResolvedValueOnce(payload([item, { ...item, vod_id: 2 }]))
      .mockRejectedValueOnce(
        new SourceFetchError(`HTTP ${status}`, 'HTTP_ERROR', status)
      );
    const result = await diagnoseSource(source);
    expect(result.status).toBe('failed');
    expect(result.message).toContain(`搜索检查失败：HTTP ${status}`);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  }
);

test.each([401, 403, 429])(
  'stops detail HTTP %s without configured HTML fallback or another sample',
  async (status) => {
    mockFetch
      .mockResolvedValueOnce(payload([item, { ...item, vod_id: 2 }]))
      .mockResolvedValueOnce(payload([item]))
      .mockRejectedValueOnce(
        new SourceFetchError(`HTTP ${status}`, 'HTTP_ERROR', status)
      );
    const result = await diagnoseSource({
      ...source,
      detail: 'https://legacy.example.com',
    });
    expect(result.status).toBe('failed');
    expect(result.message).toContain(`详情检查失败：HTTP ${status}`);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  }
);

test('reports malformed search JSON without trying a different sample', async () => {
  mockFetch
    .mockResolvedValueOnce(payload([item, { ...item, vod_id: 2 }]))
    .mockResolvedValueOnce({
      text: 'search is not available',
      elapsedMs: 12,
      status: 200,
    });
  const result = await diagnoseSource(source);
  expect(result.status).toBe('failed');
  expect(result.message).toContain('搜索检查失败');
  expect(result.message).toContain('JSON 或 XML');
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

test('blocks unsafe XML detail before any configured HTML fallback or further sample', async () => {
  mockFetch
    .mockResolvedValueOnce(payload([item, { ...item, vod_id: 2 }]))
    .mockResolvedValueOnce(payload([item]))
    .mockResolvedValueOnce({
      text: '<!DOCTYPE rss SYSTEM "file:///etc/passwd"><rss><list/></rss>',
      elapsedMs: 12,
      status: 200,
    });
  const result = await diagnoseSource({
    ...source,
    detail: 'https://legacy.example.com',
  });
  expect(result.status).toBe('failed');
  expect(result.message).toContain('DTD');
  expect(mockFetch).toHaveBeenCalledTimes(3);
});

test('cannot pass an ID-less listing without a usable independent sample', async () => {
  mockFetch.mockResolvedValue(payload([{ ...item, vod_id: undefined }]));
  const result = await diagnoseSource(source);
  expect(result).toMatchObject({ status: 'unknown', sampleCount: 0 });
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('stops after one request timeout even when the injected requester ignores cancellation', async () => {
  jest.useFakeTimers();
  mockFetch
    .mockResolvedValueOnce(payload([item, { ...item, vod_id: 2 }]))
    .mockImplementationOnce(() => new Promise(() => undefined));
  const pending = diagnoseSource(source);
  await settleRequests();
  jest.advanceTimersByTime(SOURCE_DIAGNOSTIC_LIMITS.requestTimeoutMs);
  const result = await pending;
  expect(result.status).toBe('failed');
  expect(result.message).toContain('搜索检查失败：读取来源超时');
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

test('enforces the total diagnostic deadline across individually responsive requests', async () => {
  jest.useFakeTimers();
  const samples = [1, 2, 3].map((vod_id) => ({
    ...item,
    vod_id,
    vod_play_url: '',
  }));
  mockFetch.mockImplementation(
    (input: string) =>
      new Promise((resolve) => {
        const id = new URL(input).searchParams.get('ids');
        setTimeout(
          () =>
            resolve(
              payload(
                id
                  ? samples.filter((entry) => String(entry.vod_id) === id)
                  : samples
              )
            ),
          7000
        );
      })
  );
  const pending = diagnoseSource(source);
  for (let step = 0; step < 3; step++) {
    jest.advanceTimersByTime(7000);
    await settleRequests();
  }
  jest.advanceTimersByTime(SOURCE_DIAGNOSTIC_LIMITS.timeoutMs - 21000);
  const result = await pending;
  expect(result.status).toBe('unknown');
  expect(result.message).toContain('时间或请求上限');
  expect(mockFetch).toHaveBeenCalledTimes(4);
  expect(mockFetch.mock.calls[3][1].signal.aborted).toBe(true);
});
