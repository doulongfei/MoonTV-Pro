/** @jest-environment node */
/* eslint-env jest */

import { abortError } from '../request-control';
import { metadataCacheTtl, SearchRequestCache } from '../search-cache';

describe('scoped metadata request cache', () => {
  afterEach(() => jest.useRealTimers());

  it('coalesces requests without letting one subscriber cancel another', async () => {
    const cache = new SearchRequestCache<string>();
    const firstController = new AbortController();
    let transportSignal: AbortSignal | undefined;
    let resolveRequest: (value: string) => void = () => undefined;
    const loader = jest.fn((signal: AbortSignal) => {
      transportSignal = signal;
      return new Promise<string>((resolve) => {
        resolveRequest = resolve;
      });
    });
    const first = cache.get('scope-a/source-a/query', loader, {
      signal: firstController.signal,
      ttl: () => 1000,
    });
    const second = cache.get('scope-a/source-a/query', loader, {
      ttl: () => 1000,
    });
    const cancelled = expect(first).rejects.toMatchObject({
      name: 'AbortError',
    });
    await Promise.resolve();
    firstController.abort(abortError());
    await cancelled;
    expect(transportSignal?.aborted).toBe(false);
    resolveRequest('result');
    await expect(second).resolves.toBe('result');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('aborts the transport after the last subscriber leaves and allows a fresh retry', async () => {
    const cache = new SearchRequestCache<string>();
    const controller = new AbortController();
    let transportSignal: AbortSignal | undefined;
    const loader = jest.fn((signal: AbortSignal) => {
      transportSignal = signal;
      return new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(abortError()), {
          once: true,
        });
      });
    });
    const request = cache.get('source', loader, {
      signal: controller.signal,
      ttl: () => 1000,
    });
    const cancelled = expect(request).rejects.toMatchObject({
      name: 'AbortError',
    });
    await Promise.resolve();
    controller.abort(abortError());
    await cancelled;
    expect(transportSignal?.aborted).toBe(true);
    await expect(
      cache.get('source', async () => 'retry', { ttl: () => 1000 })
    ).resolves.toBe('retry');
  });

  it('keeps authorization scopes separate and expires cached results', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(0);
    const cache = new SearchRequestCache<string>();
    const loader = jest.fn(async () => 'result');
    await cache.get('scope-a/source', loader, { ttl: () => 1000 });
    await cache.get('scope-a/source', loader, { ttl: () => 1000 });
    await cache.get('scope-b/source', loader, { ttl: () => 1000 });
    expect(loader).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1001);
    await cache.get('scope-a/source', loader, { ttl: () => 1000 });
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it('bounds retained entries and never caches failed requests', async () => {
    const cache = new SearchRequestCache<string>(1, 1000);
    const loader = jest.fn(async () => 'result');
    await cache.get('first', loader, { ttl: () => 1000 });
    await cache.get('second', loader, { ttl: () => 1000 });
    await cache.get('first', loader, { ttl: () => 1000 });
    expect(loader).toHaveBeenCalledTimes(3);
    await expect(
      cache.get(
        'failed',
        async () => {
          throw new Error('failed');
        },
        { ttl: () => 1000 }
      )
    ).rejects.toThrow('failed');
    await expect(
      cache.get('failed', async () => 'recovered', { ttl: () => 1000 })
    ).resolves.toBe('recovered');
  });

  it('does not retain potentially expiring/signed URLs', async () => {
    const value = [
      { episodes: ['https://media.example/index.m3u8?token=short-lived'] },
    ];
    const cache = new SearchRequestCache<typeof value>();
    const loader = jest.fn(async () => value);
    await cache.get('signed', loader, { ttl: metadataCacheTtl });
    await cache.get('signed', loader, { ttl: metadataCacheTtl });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(
      metadataCacheTtl([{ episodes: ['https://media.example/index.m3u8'] }])
    ).toBeLessThanOrEqual(30000);
  });

  it('forces a new URL lookup and prevents a late predecessor from restoring stale data', async () => {
    const cache = new SearchRequestCache<string>();
    let resolveOld: (value: string) => void = () => undefined;
    const oldRequest = cache.get(
      'detail',
      () =>
        new Promise<string>((resolve) => {
          resolveOld = resolve;
        }),
      { ttl: () => 30000 }
    );
    await Promise.resolve();
    await expect(
      cache.get('detail', async () => 'fresh-url', {
        ttl: () => 30000,
        fresh: true,
      })
    ).resolves.toBe('fresh-url');
    resolveOld('old-url');
    await expect(oldRequest).resolves.toBe('old-url');
    const loader = jest.fn(async () => 'unused');
    await expect(
      cache.get('detail', loader, { ttl: () => 30000 })
    ).resolves.toBe('fresh-url');
    expect(loader).not.toHaveBeenCalled();
    await expect(
      cache.get('detail', async () => 'newer-url', {
        ttl: () => 30000,
        fresh: true,
      })
    ).resolves.toBe('newer-url');
  });
});
