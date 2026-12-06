/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, renderHook } from '@testing-library/react';
import Hls from 'hls.js';

import { usePlaybackSession } from '@/hooks/usePlaybackSession';

jest.mock('hls.js', () => {
  const actual = jest.requireActual('hls.js');
  const ActualHls = actual.default || actual;
  class FakeHls {
    static instances: FakeHls[] = [];
    static isSupported = jest.fn(() => true);
    static Events = ActualHls.Events;
    static ErrorTypes = ActualHls.ErrorTypes;
    static ErrorDetails = ActualHls.ErrorDetails;
    static version = ActualHls.version;
    handlers: Record<string, Array<(...args: any[]) => void>> = {};
    inFlightFragments: Record<string, { frag: any }> = {};
    levels = [
      { height: 720, width: 1280, bitrate: 2_000_000 },
      { height: 1080, width: 1920, bitrate: 5_000_000 },
    ];
    currentLevel = 0;
    nextLevel = -1;
    capLevelToPlayerSize = true;
    destroy = jest.fn();
    loadSource = jest.fn();
    stopLoad = jest.fn();
    startLoad = jest.fn();
    recoverMediaError = jest.fn();
    attachMedia = jest.fn(() => this.emit(FakeHls.Events.MEDIA_ATTACHED));
    constructor(public config: any) {
      FakeHls.instances.push(this);
    }
    on(event: string, callback: (...args: any[]) => void) {
      this.handlers[event] = [...(this.handlers[event] || []), callback];
    }
    once(event: string, callback: (...args: any[]) => void) {
      const once = (...args: any[]) => {
        this.handlers[event] = this.handlers[event].filter((fn) => fn !== once);
        callback(...args);
      };
      this.on(event, once);
    }
    emit(event: string, data: any = {}) {
      [...(this.handlers[event] || [])].forEach((fn) => fn(event, data));
    }
  }
  return {
    __esModule: true,
    default: FakeHls,
    ErrorTypes: ActualHls.ErrorTypes,
  };
});

interface FakeInstance {
  emit: (event: string, data?: any) => void;
  destroy: jest.Mock;
  recoverMediaError: jest.Mock;
  stopLoad: jest.Mock;
  startLoad: jest.Mock;
  loadSource: jest.Mock;
  nextLevel: number;
  config: { startPosition: number };
  inFlightFragments: Record<string, { frag: any }>;
}

const fakeHls = Hls as unknown as {
  instances: FakeInstance[];
  isSupported: jest.Mock;
};

function createVideo(frameCallbacks = true) {
  const video = document.createElement('video');
  const callbacks = new Map<
    number,
    (now: number, data: { mediaTime: number }) => void
  >();
  let nextId = 0;
  const media = {
    paused: true,
    readyState: 0,
    seeking: false,
    duration: 180,
    ranges: [[0, 60]] as Array<[number, number]>,
  };
  Object.defineProperties(video, {
    paused: { get: () => media.paused },
    readyState: { get: () => media.readyState },
    seeking: { get: () => media.seeking },
    duration: { get: () => media.duration },
    buffered: {
      get: () => ({
        length: media.ranges.length,
        start: (index: number) => media.ranges[index][0],
        end: (index: number) => media.ranges[index][1],
      }),
    },
    getVideoPlaybackQuality: { value: undefined, configurable: true },
    requestVideoFrameCallback: {
      value: frameCallbacks
        ? jest.fn((callback) => {
            callbacks.set(++nextId, callback);
            return nextId;
          })
        : undefined,
      configurable: true,
    },
    cancelVideoFrameCallback: {
      value: jest.fn((id) => callbacks.delete(id)),
      configurable: true,
    },
  });
  video.play = jest.fn(() => {
    media.paused = false;
    video.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  video.pause = jest.fn(() => {
    if (!media.paused) {
      media.paused = true;
      video.dispatchEvent(new Event('pause'));
    }
  });
  video.load = jest.fn();
  video.canPlayType = jest.fn(() => 'probably');
  const dispatch = (event: string) => video.dispatchEvent(new Event(event));
  const loaded = () => {
    media.readyState = 1;
    dispatch('loadedmetadata');
    media.readyState = 3;
    dispatch('loadeddata');
    dispatch('canplay');
  };
  const frame = (time: number, presentedMediaTime = time) => {
    video.currentTime = time;
    const entry = callbacks.entries().next().value;
    if (entry) {
      callbacks.delete(entry[0]);
      entry[1](performance.now(), { mediaTime: presentedMediaTime });
    }
  };
  return { video, media, loaded, frame, dispatch, callbacks };
}

const transientError = () => ({
  type: Hls.ErrorTypes.NETWORK_ERROR,
  details: Hls.ErrorDetails.FRAG_LOAD_ERROR,
  fatal: true,
  error: new Error('network interrupted'),
});

describe('usePlaybackSession lifecycle', () => {
  it('records an explicit pause intent while the loading video is already physically paused', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8');
      result.current.setPaused(true);
      media.loaded();
      media.frame(0);
    });
    expect(result.current.getPlaybackIntent()?.paused).toBe(true);
    expect(media.video.play).not.toHaveBeenCalled();
    expect(result.current.status).toBe('paused');
  });
  beforeEach(() => {
    jest.useFakeTimers();
    fakeHls.instances.length = 0;
    fakeHls.isSupported.mockReturnValue(true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('requires a target frame and advancing media time before reporting ready', () => {
    const media = createVideo();
    const onReady = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onReady,
      });
      media.loaded();
      media.dispatch('playing');
      media.frame(0);
    });
    expect(onReady).not.toHaveBeenCalled();
    act(() => media.frame(0.1));
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(result.current.state.ready).toBe(true);
    act(() => media.frame(0.2));
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('restores a paused position and waits for its target frame without autoplay', () => {
    const media = createVideo();
    const onReady = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        startTime: 42,
        paused: true,
        onReady,
      });
      media.loaded();
    });
    expect(media.video.currentTime).toBe(42);
    expect(onReady).not.toHaveBeenCalled();
    act(() => media.frame(42));
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(media.video.play).not.toHaveBeenCalled();
    expect(result.current.status).toBe('paused');
  });

  it('destroys the previous pipeline and ignores late errors and stale cleanup', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result, unmount } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    let oldCleanup: () => void = () => undefined;
    act(() => {
      oldCleanup = result.current.attach(
        media.video,
        'https://video.example/old.m3u8',
        { onFailure }
      );
      result.current.attach(media.video, 'https://video.example/new.m3u8', {
        onFailure,
      });
    });
    const [old, current] = fakeHls.instances;
    expect(old.destroy).toHaveBeenCalledTimes(1);
    act(() => {
      oldCleanup();
      old.emit(Hls.Events.ERROR, {
        ...transientError(),
        response: { code: 403 },
      });
    });
    expect(current.destroy).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    expect(result.current.status).toBe('loading');
    unmount();
    expect(current.destroy).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    expect(media.callbacks.size).toBe(0);
  });

  it('bounds a continuous failure to 20 seconds including its built-in retries', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      });
      jest.advanceTimersByTime(4000);
      fakeHls.instances[0].emit(Hls.Events.ERROR, transientError());
      fakeHls.instances[0].emit(Hls.Events.ERROR, transientError());
      jest.advanceTimersByTime(19999);
    });
    expect(fakeHls.instances[0].startLoad).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('failed');
  });

  it('does not abort a slow first fragment while playlist, key and bytes progress', () => {
    const media = createVideo();
    const onReady = jest.fn();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onReady,
        onFailure,
      });
    });
    const hls = fakeHls.instances[0];
    act(() => {
      hls.emit(Hls.Events.MANIFEST_LOADING);
      jest.advanceTimersByTime(9000);
      hls.emit(Hls.Events.MANIFEST_LOADED);
      hls.emit(Hls.Events.KEY_LOADING);
      jest.advanceTimersByTime(7000);
      hls.emit(Hls.Events.KEY_LOADED);
    });
    const frag = {
      type: 'main',
      sn: 1,
      duration: 9.7,
      stats: {
        loaded: 0,
        aborted: false,
        loading: { start: 16000, first: 16500, end: 0 },
      },
    };
    act(() => hls.emit(Hls.Events.FRAG_LOADING, { frag }));
    for (let second = 1; second <= 25; second += 1) {
      act(() => {
        frag.stats.loaded += 100000;
        jest.advanceTimersByTime(1000);
      });
    }
    expect(hls.stopLoad).not.toHaveBeenCalled();
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(result.current.metrics.faultElapsedMs).toBe(0);
    expect(result.current.metrics.loadStage).toBe('fragment');
    expect(result.current.metrics.requestBytes).toBe(2500000);
    expect(onFailure).not.toHaveBeenCalled();
    act(() => {
      frag.stats.loading.end = performance.now();
      hls.emit(Hls.Events.FRAG_LOADED, { frag });
      media.loaded();
      media.frame(0.1);
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('playing');
  });

  it('bounds a downloaded first fragment that never decodes or appends', () => {
    const media = createVideo();
    media.media.ranges = [];
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      })
    );
    const hls = fakeHls.instances[0];
    const frag = {
      type: 'main',
      sn: 1,
      duration: 10,
      stats: {
        loaded: 1_000_000,
        aborted: false,
        loading: { start: 0, first: 100, end: 0 },
      },
    };
    act(() => {
      hls.emit(Hls.Events.FRAG_LOADING, { frag });
      jest.advanceTimersByTime(1000);
      frag.stats.loading.end = performance.now();
      hls.emit(Hls.Events.FRAG_LOADED, { frag });
      jest.advanceTimersByTime(29999);
    });
    expect(hls.recoverMediaError).not.toHaveBeenCalled();
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(result.current.metrics.faultElapsedMs).toBe(0);
    act(() => jest.advanceTimersByTime(1));
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(result.current.status).toBe('recovering');
    act(() => jest.advanceTimersByTime(19999));
    expect(onFailure).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('failed');
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
  });

  it('waits for active alternate audio and subsequent media progress before first frame', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      })
    );
    const hls = fakeHls.instances[0];
    act(() => {
      jest.advanceTimersByTime(1000);
      hls.emit(Hls.Events.FRAG_LOADED, {
        frag: {
          type: 'main',
          sn: 1,
          duration: 10,
          stats: {
            loaded: 1_000_000,
            loading: { start: 0, first: 100, end: 1000 },
          },
        },
      });
      jest.advanceTimersByTime(20000);
      hls.emit(Hls.Events.KEY_LOADING);
      jest.advanceTimersByTime(9000);
      hls.emit(Hls.Events.KEY_LOADED);
    });
    const audio = {
      type: 'audio',
      sn: 1,
      stats: {
        loaded: 0,
        aborted: false,
        loading: { start: 30000, first: 30500, end: 0 },
      },
    };
    act(() => {
      hls.inFlightFragments.audio = { frag: audio };
      hls.emit(Hls.Events.FRAG_LOADING, { frag: audio });
    });
    for (let second = 0; second < 40; second += 1) {
      act(() => {
        audio.stats.loaded += 1000;
        jest.advanceTimersByTime(1000);
      });
    }
    act(() => {
      audio.stats.loading.end = performance.now();
      hls.emit(Hls.Events.FRAG_LOADED, { frag: audio });
      jest.advanceTimersByTime(29000);
      hls.emit(Hls.Events.FRAG_PARSED);
      jest.advanceTimersByTime(29000);
      hls.emit(Hls.Events.BUFFER_APPENDED);
      jest.advanceTimersByTime(29000);
    });
    expect(hls.recoverMediaError).not.toHaveBeenCalled();
    expect(hls.stopLoad).not.toHaveBeenCalled();
    expect(result.current.metrics.faultElapsedMs).toBe(0);
    expect(onFailure).not.toHaveBeenCalled();
    act(() => {
      media.loaded();
      media.frame(0.1);
    });
    expect(result.current.status).toBe('playing');
  });

  it('pauses an initial media fault while its one recovery downloads and keeps the spent budget', () => {
    const media = createVideo();
    media.media.ranges = [];
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      })
    );
    const hls = fakeHls.instances[0];
    const frag = {
      type: 'main',
      sn: 1,
      duration: 10,
      stats: {
        loaded: 1_000_000,
        aborted: false,
        loading: { start: 0, first: 100, end: 1000 },
      },
    };
    act(() => {
      jest.advanceTimersByTime(1000);
      hls.emit(Hls.Events.FRAG_LOADED, { frag });
      jest.advanceTimersByTime(30000);
      jest.advanceTimersByTime(10000);
      frag.stats = {
        loaded: 0,
        aborted: false,
        loading: { start: 41000, first: 41500, end: 0 },
      };
      hls.emit(Hls.Events.FRAG_LOADING, { frag });
    });
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
    for (let second = 0; second < 30; second += 1) {
      act(() => {
        frag.stats.loaded += 1000;
        jest.advanceTimersByTime(1000);
      });
    }
    expect(onFailure).not.toHaveBeenCalled();
    expect(result.current.metrics.faultElapsedMs).toBe(10500);
    act(() => {
      frag.stats.loading.end = performance.now();
      hls.emit(Hls.Events.FRAG_LOADED, { frag });
      jest.advanceTimersByTime(30000);
      jest.advanceTimersByTime(9499);
    });
    expect(onFailure).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('failed');
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(hls.startLoad).not.toHaveBeenCalled();
  });

  it('lets an internal timeout retry receive a slow fragment without a second abort', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      })
    );
    const hls = fakeHls.instances[0];
    act(() => {
      jest.advanceTimersByTime(10000);
      hls.emit(Hls.Events.ERROR, {
        ...transientError(),
        fatal: false,
        details: Hls.ErrorDetails.FRAG_LOAD_TIMEOUT,
        error: new Error('https://video.example/private?token=do-not-copy'),
      });
    });
    const frag = {
      type: 'main',
      sn: 1,
      duration: 10,
      stats: {
        loaded: 0,
        aborted: false,
        loading: { start: 10000, first: 12500, end: 0 },
      },
    };
    act(() => {
      hls.emit(Hls.Events.FRAG_LOADING, { frag });
      jest.advanceTimersByTime(2500);
    });
    for (let second = 1; second <= 25; second += 1) {
      act(() => {
        frag.stats.loaded += 100000;
        jest.advanceTimersByTime(1000);
      });
    }
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(hls.stopLoad).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    expect(result.current.metrics.lastError).toMatchObject({
      details: Hls.ErrorDetails.FRAG_LOAD_TIMEOUT,
      fatal: false,
      httpStatus: null,
    });
    expect(result.current.exportDiagnostics()).not.toContain('do-not-copy');
    act(() => {
      frag.stats.loading.end = performance.now();
      hls.emit(Hls.Events.FRAG_LOADED, { frag });
      media.loaded();
      media.frame(0.1);
    });
    expect(result.current.status).toBe('playing');
  });

  it('still bounds an actual playback stall after confirming network inactivity', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      });
      media.loaded();
      media.frame(0.1);
      media.media.ranges = [];
      media.dispatch('waiting');
      jest.advanceTimersByTime(29999);
    });
    expect(fakeHls.instances[0].startLoad).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(result.current.status).toBe('failed');
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('recognizes byte progress when HLS retries the same Fragment with new stats', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      })
    );
    const hls = fakeHls.instances[0];
    const frag = {
      type: 'main',
      sn: 1,
      duration: 10,
      stats: {
        loaded: 1_000_000,
        aborted: false,
        loading: { start: 0, first: 100, end: 0 },
      },
    };
    act(() => {
      hls.emit(Hls.Events.FRAG_LOADING, { frag });
      jest.advanceTimersByTime(1000);
      hls.emit(Hls.Events.ERROR, { ...transientError(), fatal: false });
      frag.stats = {
        loaded: 0,
        aborted: false,
        loading: { start: 1000, first: 1500, end: 0 },
      };
      hls.emit(Hls.Events.FRAG_LOADING, { frag });
    });
    for (let second = 1; second <= 25; second += 1) {
      act(() => {
        frag.stats.loaded += 5000;
        jest.advanceTimersByTime(1000);
      });
    }
    expect(hls.stopLoad).not.toHaveBeenCalled();
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    expect(result.current.metrics.requestBytes).toBe(125000);
  });

  it('does not reload the manifest when media recovery re-attaches the element', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(media.video, 'https://video.example/a.m3u8')
    );
    const hls = fakeHls.instances[0];
    expect(hls.loadSource).toHaveBeenCalledTimes(1);
    act(() => hls.emit(Hls.Events.MEDIA_ATTACHED));
    expect(hls.loadSource).toHaveBeenCalledTimes(1);
  });

  it('re-requests an initially failed manifest once instead of resuming absent levels', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      })
    );
    const hls = fakeHls.instances[0];
    const manifestError = {
      ...transientError(),
      details: Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT,
    };
    act(() => {
      hls.emit(Hls.Events.ERROR, manifestError);
      hls.emit(Hls.Events.ERROR, manifestError);
    });
    expect(hls.loadSource).toHaveBeenCalledTimes(2);
    expect(hls.startLoad).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(20000));
    expect(hls.loadSource).toHaveBeenCalledTimes(2);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('failed');
  });

  it('bounds a seek with a downloaded target but no picture after an earlier success', () => {
    const media = createVideo();
    const onReady = jest.fn();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onReady,
        onFailure,
      });
      media.loaded();
      media.frame(0.1);
      media.video.currentTime = 30;
      media.media.seeking = true;
      media.dispatch('seeking');
      media.media.ranges = [];
      jest.advanceTimersByTime(1000);
      fakeHls.instances[0].emit(Hls.Events.FRAG_LOADED, {
        frag: {
          type: 'main',
          sn: 3,
          duration: 10,
          stats: {
            loaded: 1000000,
            loading: { start: 0, first: 100, end: 1000 },
          },
        },
      });
      media.media.seeking = false;
      media.dispatch('seeked');
      jest.advanceTimersByTime(29999);
    });
    expect(result.current.status).toBe('seeking');
    expect(result.current.state.ready).toBe(true);
    expect(fakeHls.instances[0].recoverMediaError).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(fakeHls.instances[0].recoverMediaError).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('recovering');
    act(() => jest.advanceTimersByTime(20000));
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('failed');
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(result.current.metrics.rebufferCount).toBe(0);
  });

  it('ignores an old presented frame after seeking backwards without poisoning progress', () => {
    const media = createVideo();
    const onReady = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        startTime: 80,
        onReady,
      });
      media.loaded();
      media.frame(80.1);
      media.video.currentTime = 10;
      media.media.seeking = true;
      media.dispatch('seeking');
      media.media.seeking = false;
      media.dispatch('seeked');
      media.frame(10, 80.1);
    });
    expect(result.current.status).toBe('seeking');
    expect(onReady).toHaveBeenCalledTimes(1);
    act(() => media.frame(10.1));
    expect(result.current.status).toBe('playing');
    act(() => media.frame(10.2));
    expect(result.current.status).toBe('playing');
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('keeps a seek alive while target bytes progress and does not treat its wait as healthy playback', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      });
      media.loaded();
      media.frame(0.1);
      fakeHls.instances[0].emit(Hls.Events.ERROR, transientError());
      jest.advanceTimersByTime(1000);
      media.frame(0.2);
      jest.advanceTimersByTime(500);
      media.video.currentTime = 30;
      media.media.seeking = true;
      media.dispatch('seeking');
    });
    const frag = {
      type: 'main',
      sn: 3,
      duration: 10,
      stats: {
        loaded: 0,
        aborted: false,
        loading: { start: 1500, first: 2000, end: 0 },
      },
    };
    act(() => fakeHls.instances[0].emit(Hls.Events.FRAG_LOADING, { frag }));
    for (let second = 0; second < 35; second += 1) {
      act(() => {
        frag.stats.loaded += 1000;
        jest.advanceTimersByTime(1000);
      });
    }
    expect(onFailure).not.toHaveBeenCalled();
    expect(result.current.metrics.faultElapsedMs).toBe(1000);
    act(() => {
      frag.stats.loading.end = performance.now();
      fakeHls.instances[0].emit(Hls.Events.FRAG_LOADED, { frag });
      media.media.seeking = false;
      media.dispatch('seeked');
      media.frame(30.1);
      jest.advanceTimersByTime(500);
    });
    expect(result.current.status).toBe('playing');
    expect(result.current.metrics.recoveryAttempts).toBe(1);
    for (let second = 1; second <= 30; second += 1) {
      act(() => {
        jest.advanceTimersByTime(1000);
        media.frame(30.1 + second);
      });
    }
    act(() => jest.advanceTimersByTime(500));
    expect(result.current.metrics.recoveryAttempts).toBe(0);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('bounds a quiet recovery target after progress paused its initial fault clock', () => {
    const media = createVideo();
    media.media.ranges = [];
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      });
      media.loaded();
      media.frame(0.1);
      fakeHls.instances[0].emit(Hls.Events.ERROR, transientError());
      jest.advanceTimersByTime(1000);
      fakeHls.instances[0].emit(Hls.Events.KEY_LOADED);
      jest.advanceTimersByTime(30000);
    });
    expect(onFailure).not.toHaveBeenCalled();
    expect(fakeHls.instances[0].startLoad).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(19000));
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('failed');
    expect(fakeHls.instances[0].startLoad).toHaveBeenCalledTimes(1);
  });

  it('does not charge a paused prefetch stall before the target frame is available', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      });
      media.loaded();
      media.video.pause();
      fakeHls.instances[0].emit(Hls.Events.FRAG_LOADING, {
        frag: {
          type: 'main',
          sn: 1,
          duration: 10,
          stats: {
            loaded: 1000,
            aborted: false,
            loading: { start: 0, first: 100, end: 0 },
          },
        },
      });
      jest.advanceTimersByTime(60000);
    });
    expect(result.current.status).toBe('paused');
    expect(result.current.getPlaybackIntent()?.paused).toBe(true);
    expect(result.current.metrics.faultElapsedMs).toBe(0);
    expect(result.current.metrics.recoveryAttempts).toBe(0);
    expect(onFailure).not.toHaveBeenCalled();
    act(() => {
      media.video.play();
      media.frame(0.1);
    });
    expect(result.current.status).toBe('playing');
  });

  it('defers a fatal prefetch failure until playback resumes and then recovers once', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      });
      media.loaded();
      media.video.pause();
      fakeHls.instances[0].emit(Hls.Events.ERROR, transientError());
      jest.advanceTimersByTime(60000);
    });
    expect(result.current.status).toBe('paused');
    expect(result.current.metrics.faultElapsedMs).toBe(0);
    expect(fakeHls.instances[0].startLoad).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    act(() => {
      media.video.play();
      media.frame(0.1);
      jest.advanceTimersByTime(500);
    });
    expect(fakeHls.instances[0].startLoad).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('playing');
    expect(result.current.metrics.recoveryAttempts).toBe(1);
  });

  it.each(['native', 'hls'])(
    'exposes a paused %s MediaError for retry when play cannot emit an event',
    (engine) => {
      fakeHls.isSupported.mockReturnValue(engine === 'hls');
      const media = createVideo();
      const onFailure = jest.fn();
      const { result } = renderHook(() =>
        usePlaybackSession({ preference: 'smooth' })
      );
      act(() => {
        result.current.attach(media.video, 'https://video.example/a.m3u8', {
          onFailure,
        });
        media.loaded();
        media.video.pause();
        Object.defineProperty(media.video, 'error', { value: { code: 3 } });
        if (engine === 'hls')
          fakeHls.instances[0].emit(Hls.Events.ERROR, {
            ...transientError(),
            type: Hls.ErrorTypes.MEDIA_ERROR,
            details: Hls.ErrorDetails.BUFFER_APPEND_ERROR,
          });
        else media.dispatch('error');
      });
      expect(result.current.status).toBe('failed');
      expect(result.current.getPlaybackIntent()?.paused).toBe(true);
      expect(result.current.metrics.faultElapsedMs).toBe(0);
      expect(result.current.metrics.recoveryAttempts).toBe(0);
      expect(onFailure).toHaveBeenCalledTimes(1);
    }
  );

  it('excludes startup, pause and seek from rebuffer counts', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8');
      media.dispatch('waiting');
      media.loaded();
      media.frame(0.1);
      media.video.pause();
      media.dispatch('waiting');
      media.video.play();
      media.media.seeking = true;
      media.dispatch('seeking');
      media.dispatch('waiting');
      media.media.seeking = false;
      media.dispatch('seeked');
      media.frame(0.2);
      jest.advanceTimersByTime(500);
    });
    expect(result.current.metrics.rebufferCount).toBe(0);
    act(() => {
      media.dispatch('waiting');
      media.dispatch('waiting');
      jest.advanceTimersByTime(500);
    });
    expect(result.current.metrics.rebufferCount).toBe(1);
    expect(result.current.metrics.rebufferMs).toBe(500);
  });

  it('stops the fault clock when playback resumes and re-arms after 30 healthy seconds', () => {
    const media = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        onFailure,
      });
      media.loaded();
      media.frame(0.1);
      fakeHls.instances[0].emit(Hls.Events.ERROR, transientError());
      jest.advanceTimersByTime(1000);
      media.frame(0.2);
    });
    for (let second = 1; second <= 29; second += 1) {
      act(() => {
        jest.advanceTimersByTime(1000);
        media.frame(second + 0.2);
      });
    }
    expect(result.current.status).toBe('playing');
    expect(result.current.metrics.recoveryAttempts).toBe(1);
    expect(result.current.metrics.faultElapsedMs).toBe(1000);
    expect(onFailure).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(1000);
      media.frame(30.2);
      jest.advanceTimersByTime(500);
    });
    expect(result.current.metrics.recoveryAttempts).toBe(0);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('preserves position, playback rate and play intent on explicit retry', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8');
      media.loaded();
      media.frame(0.1);
      media.video.currentTime = 65;
      media.video.playbackRate = 1.5;
      result.current.retry();
    });
    expect(fakeHls.instances[1].config.startPosition).toBe(65);
    expect(media.video.playbackRate).toBe(1.5);
    act(() => {
      media.loaded();
      media.frame(65.1);
    });
    expect(result.current.state.ready).toBe(true);
    expect(result.current.status).toBe('playing');
  });

  it('preserves play intent after a terminal failure pauses the media element', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    const getter = result.current.getPlaybackIntent;
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8', {
        playbackRate: 1.5,
      });
      media.loaded();
      media.frame(0.1);
      fakeHls.instances[0].emit(Hls.Events.ERROR, {
        ...transientError(),
        response: { code: 403 },
      });
    });
    expect(media.video.paused).toBe(true);
    expect(result.current.status).toBe('failed');
    expect(getter()).toEqual({ paused: false, playbackRate: 1.5 });
    expect(result.current.getPlaybackIntent).toBe(getter);
    act(() => {
      result.current.retry();
      media.loaded();
      media.frame(0.2);
    });
    expect(getter()?.paused).toBe(false);
    expect(media.video.paused).toBe(false);
    act(() => result.current.destroy());
    expect(getter()).toBeNull();
  });

  it('honors user pause before the first frame and keeps that intent on retry', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8');
      // Source replacement may queue a pause before its new metadata; ignore it.
      media.dispatch('pause');
    });
    expect(result.current.getPlaybackIntent()?.paused).toBe(false);
    act(() => {
      media.loaded();
      // play() was requested, but no presented frame has confirmed readiness yet.
      media.video.pause();
    });
    expect(result.current.state.ready).toBe(false);
    expect(result.current.getPlaybackIntent()?.paused).toBe(true);
    act(() => {
      result.current.retry();
      media.loaded();
      media.frame(0);
    });
    expect(result.current.getPlaybackIntent()?.paused).toBe(true);
    expect(result.current.status).toBe('paused');
  });

  it('accepts user pause during network recovery and seeking', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8');
      media.loaded();
      media.frame(0.1);
      fakeHls.instances[0].emit(Hls.Events.ERROR, transientError());
      media.video.pause();
    });
    expect(result.current.getPlaybackIntent()?.paused).toBe(true);
    act(() => {
      media.video.play();
      media.media.seeking = true;
      media.dispatch('seeking');
      media.video.pause();
    });
    expect(result.current.getPlaybackIntent()?.paused).toBe(true);
  });

  it('does not let a canceled attachment clear the new session intent', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    let canceled: () => void = () => undefined;
    act(() => {
      canceled = result.current.attach(
        media.video,
        'https://video.example/old.m3u8'
      );
      result.current.attach(media.video, 'https://video.example/new.m3u8', {
        paused: true,
        playbackRate: 2,
      });
      canceled();
    });
    expect(result.current.getPlaybackIntent()).toEqual({
      paused: true,
      playbackRate: 2,
    });
  });

  it('offers only manifest variants and keeps a manual level locked', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(media.video, 'https://video.example/a.m3u8');
      fakeHls.instances[0].emit(Hls.Events.MANIFEST_PARSED);
      result.current.setQuality(1);
    });
    expect(result.current.levels.map((level) => level.height)).toEqual([
      720, 1080,
    ]);
    expect(result.current.selectedQuality).toBe(1);
    expect(fakeHls.instances[0].nextLevel).toBe(1);
    act(() => result.current.setQuality(99));
    expect(result.current.selectedQuality).toBe(1);
    act(() => result.current.setQuality(-1));
    expect(fakeHls.instances[0].nextLevel).toBe(-1);
  });

  it('falls back to native HLS and treats autoplay blocking as paused', async () => {
    fakeHls.isSupported.mockReturnValue(false);
    const media = createVideo(false);
    media.video.play = jest.fn(() =>
      Promise.reject(new DOMException('gesture required', 'NotAllowedError'))
    );
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    await act(async () => {
      result.current.attach(media.video, 'https://video.example/a.m3u8');
      media.loaded();
      await Promise.resolve();
    });
    expect(fakeHls.instances).toHaveLength(0);
    expect(result.current.state.engine).toBe('native');
    expect(result.current.status).toBe('paused');
    expect(result.current.state.error).toBeNull();
  });

  it('allows slow native startup progress but bounds a completely idle native load', () => {
    fakeHls.isSupported.mockReturnValue(false);
    const slow = createVideo();
    const idle = createVideo();
    const onFailure = jest.fn();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() =>
      result.current.attach(slow.video, 'https://video.example/slow.m3u8', {
        onFailure,
      })
    );
    for (let period = 0; period < 12; period += 1) {
      act(() => {
        jest.advanceTimersByTime(5000);
        slow.dispatch('progress');
      });
    }
    expect(slow.video.load).toHaveBeenCalledTimes(1);
    expect(result.current.metrics.faultElapsedMs).toBe(0);
    expect(onFailure).not.toHaveBeenCalled();
    act(() => {
      slow.loaded();
      slow.frame(0.1);
    });
    expect(result.current.status).toBe('playing');
    act(() => {
      result.current.attach(idle.video, 'https://video.example/idle.m3u8', {
        onFailure,
      });
      jest.advanceTimersByTime(29999);
    });
    expect(idle.video.load).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1));
    expect(idle.video.load).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('recovering');
    act(() => jest.advanceTimersByTime(20000));
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('failed');
  });

  it('copies diagnostic measurements without exposing signed stream URLs', () => {
    const media = createVideo();
    const { result } = renderHook(() =>
      usePlaybackSession({ preference: 'smooth' })
    );
    act(() => {
      result.current.attach(
        media.video,
        'https://video.example/private/a.m3u8?token=secret'
      );
    });
    const diagnostic = result.current.exportDiagnostics();
    expect(diagnostic).toContain('video.example');
    expect(diagnostic).not.toContain('token');
    expect(diagnostic).not.toContain('/private');
  });
});
