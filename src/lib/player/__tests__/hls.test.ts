import Hls, { ErrorData, HlsConfig } from 'hls.js';

import {
  classifyHlsError,
  createHlsConfig,
  restartHlsNetwork,
} from '@/lib/player/hls';

describe('HLS playback configuration', () => {
  it('uses the installed worker version and standard manifest/fragment loaders', () => {
    const config = createHlsConfig('smooth', 65);
    expect(config.workerPath).toBe(`/player/hls-${Hls.version}.worker.js`);
    expect(config.loader).toBeUndefined();
    expect(config.pLoader).toBeUndefined();
    expect(config.fLoader).toBeUndefined();
    expect(config.progressive).toBe(false);
    expect(config.startPosition).toBe(65);
    expect(config.maxBufferLength).toBe(60);
    expect(config.maxMaxBufferLength).toBe(120);
    expect(config.backBufferLength).toBe(30);
    expect(config.fragLoadPolicy?.default.errorRetry?.maxNumRetry).toBe(1);
    expect(config.fragLoadPolicy?.default.maxTimeToFirstByteMs).toBe(10000);
    expect(config.fragLoadPolicy?.default.maxLoadTimeMs).toBe(120000);
  });

  it('keeps authorization and missing resources out of automatic retry loops', () => {
    const error = {
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: Hls.ErrorDetails.FRAG_LOAD_ERROR,
      response: { code: 403 },
      fatal: true,
    } as ErrorData;
    expect(classifyHlsError(error)).toMatchObject({
      kind: 'authorization',
      permanent: true,
    });
    expect(
      classifyHlsError({ ...error, response: { code: 404, url: '' } })
    ).toMatchObject({ kind: 'unavailable', permanent: true });
  });

  it('actually issues a second initial manifest request with the installed HLS engine', () => {
    const requests: string[] = [];
    class NoNetworkLoader {
      stats = {
        aborted: false,
        loaded: 0,
        loading: { start: 0, first: 0, end: 0 },
      };
      load(context: { url: string }) {
        requests.push(context.url);
      }
      destroy() {
        /* No transport is created by this test loader. */
      }
      abort() {
        this.stats.aborted = true;
      }
    }
    const hls = new Hls({
      enableWorker: false,
      loader: NoNetworkLoader as unknown as HlsConfig['loader'],
    });
    const url = 'https://video.example/manifest.m3u8';
    let recoveries = 0;
    hls.on(Hls.Events.ERROR, (_event, error) => {
      if (error.fatal && recoveries++ === 0)
        restartHlsNetwork(hls, url, 0, true);
    });
    try {
      hls.loadSource(url);
      expect(requests).toEqual([url]);
      hls.trigger(Hls.Events.ERROR, {
        type: Hls.ErrorTypes.NETWORK_ERROR,
        details: Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT,
        fatal: true,
        error: new Error('simulated loader timeout'),
      });
      expect(recoveries).toBe(1);
      expect(requests).toEqual([url, url]);
    } finally {
      hls.destroy();
    }
  });
});
