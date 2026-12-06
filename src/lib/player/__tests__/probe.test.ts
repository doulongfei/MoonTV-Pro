import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { probePlaybackUrl } from '../probe';

interface MockInstance {
  video: HTMLVideoElement;
  destroy: ReturnType<typeof jest.fn>;
  loadSource: ReturnType<typeof jest.fn>;
  emit: (event: string, data: unknown) => void;
}

jest.mock('hls.js', () => {
  class MockHls {
    static instances: MockHls[] = [];
    static isSupported = jest.fn(() => true);
    static Events = {
      MANIFEST_LOADED: 'manifest',
      FRAG_LOADED: 'loaded',
      FRAG_BUFFERED: 'buffered',
      ERROR: 'error',
    };
    static ErrorTypes = { NETWORK_ERROR: 'network' };
    listeners = new Map<string, (event: string, data: unknown) => void>();
    levels = [{ width: 1920, height: 1080 }];
    video?: HTMLVideoElement;
    destroy = jest.fn(() => this.listeners.clear());
    loadSource = jest.fn();
    constructor() {
      MockHls.instances.push(this);
    }
    attachMedia(video: HTMLVideoElement) {
      this.video = video;
    }
    on(event: string, handler: (event: string, data: unknown) => void) {
      this.listeners.set(event, handler);
    }
    emit(event: string, data: unknown) {
      this.listeners.get(event)?.(event, data);
    }
  }
  return { __esModule: true, default: MockHls };
});

const mockHls = (
  jest.requireMock('hls.js') as {
    default: {
      instances: MockInstance[];
      isSupported: ReturnType<typeof jest.fn>;
    };
  }
).default;
const flushImport = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('manual source probe lifecycle', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockHls.instances.length = 0;
    mockHls.isSupported.mockReturnValue(true);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not create a hidden player after cancellation before the import resolves', async () => {
    const controller = new AbortController();
    const result = probePlaybackUrl('https://media.example/current.m3u8', {
      signal: controller.signal,
    });
    const rejected = expect(result).rejects.toMatchObject({ code: 'aborted' });
    controller.abort();
    await rejected;
    await flushImport();
    expect(mockHls.instances).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('destroys the current probe exactly once on cancellation and releases its timer', async () => {
    const controller = new AbortController();
    const result = probePlaybackUrl('https://media.example/current.m3u8', {
      signal: controller.signal,
    });
    const rejected = expect(result).rejects.toMatchObject({ code: 'aborted' });
    await flushImport();
    const instance = mockHls.instances[0];
    expect(instance.loadSource).toHaveBeenCalledWith(
      'https://media.example/current.m3u8'
    );
    controller.abort();
    await rejected;
    jest.runAllTimers();
    expect(instance.destroy).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('destroys a timed out probe instead of leaving downloads alive', async () => {
    const result = probePlaybackUrl('https://media.example/current.m3u8', {
      timeoutMs: 100,
    });
    const rejected = expect(result).rejects.toMatchObject({ code: 'timeout' });
    await flushImport();
    jest.advanceTimersByTime(100);
    await rejected;
    expect(mockHls.instances[0].destroy).toHaveBeenCalledTimes(1);
  });

  it('allows only one manual probe across a sidebar and an open source dialog', async () => {
    const first = probePlaybackUrl('https://media.example/first.m3u8');
    const firstRejected = expect(first).rejects.toMatchObject({
      code: 'aborted',
    });
    await flushImport();
    const controller = new AbortController();
    const second = probePlaybackUrl('https://media.example/second.m3u8', {
      signal: controller.signal,
    });
    const secondRejected = expect(second).rejects.toMatchObject({
      code: 'aborted',
    });
    await firstRejected;
    await flushImport();
    expect(mockHls.instances[0].destroy).toHaveBeenCalledTimes(1);
    expect(mockHls.instances[1].destroy).not.toHaveBeenCalled();
    controller.abort();
    await secondRejected;
    expect(mockHls.instances[1].destroy).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('uses one fragment’s own byte and timing counters and cleans up after success', async () => {
    const result = probePlaybackUrl('https://media.example/current.m3u8');
    await flushImport();
    const instance = mockHls.instances[0];
    const frag = {
      type: 'main',
      sn: 3,
      level: 0,
      duration: 4,
      stats: { loaded: 2000, loading: { start: 100, end: 1100 } },
      elementaryStreams: { video: { startPTS: 8, endPTS: 12 } },
    };
    instance.emit('manifest', { stats: { loading: { start: 20, end: 70 } } });
    instance.emit('loaded', { frag });
    instance.emit('buffered', { frag });
    await expect(result).resolves.toMatchObject({
      quality: '1080p',
      manifestLoadMs: 50,
      throughputBytesPerSecond: 2000,
      segmentDownloadMs: 1000,
      segmentDurationSeconds: 4,
    });
    expect(instance.destroy).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ignores audio/init fragments and measures the same valid buffered video fragment', async () => {
    const result = probePlaybackUrl('https://media.example/current.m3u8');
    const success = jest.fn();
    void result.then(success);
    await flushImport();
    const instance = mockHls.instances[0];
    const audio = {
      type: 'audio',
      sn: 1,
      level: 0,
      duration: 2,
      stats: { loaded: 100, loading: { start: 0, end: 100 } },
      elementaryStreams: { audio: { startPTS: 0, endPTS: 2 } },
    };
    instance.emit('loaded', { frag: audio });
    instance.emit('buffered', { frag: audio });
    instance.emit('buffered', { frag: { ...audio, type: 'main' } });
    instance.emit('buffered', {
      frag: {
        ...audio,
        type: 'main',
        sn: 'initSegment',
        elementaryStreams: { video: { startPTS: 0, endPTS: 2 } },
      },
    });
    await Promise.resolve();
    expect(success).not.toHaveBeenCalled();
    expect(instance.destroy).not.toHaveBeenCalled();
    instance.emit('buffered', {
      frag: {
        type: 'main',
        sn: 2,
        level: 0,
        duration: 10,
        stats: { loaded: 20000, loading: { start: 500, end: 2500 } },
        elementaryStreams: { video: { startPTS: 10, endPTS: 20 } },
      },
    });
    await expect(result).resolves.toMatchObject({
      throughputBytesPerSecond: 10000,
      segmentDownloadMs: 2000,
      segmentDurationSeconds: 10,
    });
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });

  it('reports inconclusive timeout when only an audio track buffered', async () => {
    const result = probePlaybackUrl('https://media.example/current.m3u8', {
      timeoutMs: 100,
    });
    const rejected = expect(result).rejects.toMatchObject({
      code: 'timeout',
      message: '检测超时：限定时间内未确认视频片段，仍可直接尝试播放',
    });
    await flushImport();
    mockHls.instances[0].emit('buffered', {
      frag: { type: 'audio', sn: 1 },
    });
    jest.advanceTimersByTime(100);
    await rejected;
    expect(mockHls.instances[0].destroy).toHaveBeenCalledTimes(1);
  });

  it('retains an actionable HTTP failure reason and destroys the probe', async () => {
    const result = probePlaybackUrl('https://media.example/current.m3u8');
    const rejected = expect(result).rejects.toMatchObject({
      code: 'network',
      message: '线路返回 HTTP 403，本集暂不可访问',
    });
    await flushImport();
    mockHls.instances[0].emit('error', {
      fatal: true,
      type: 'network',
      response: { code: 403 },
    });
    await rejected;
    expect(mockHls.instances[0].destroy).toHaveBeenCalledTimes(1);
  });
});
