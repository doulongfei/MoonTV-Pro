import Hls, { ErrorData } from 'hls.js';

import { classifyHlsError, createHlsConfig } from '@/lib/player/hls';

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
});
