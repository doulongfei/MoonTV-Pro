/** @jest-environment node */
/* eslint-env jest */

import { abortError, fetchTextWithTimeout } from '../request-control';

const originalFetch = global.fetch;

describe('upstream request cancellation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('times out a stalled response body even after headers have arrived', async () => {
    let transportSignal: AbortSignal | undefined;
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      transportSignal = init?.signal as AbortSignal;
      return {
        ok: true,
        text: () => new Promise<string>(() => undefined),
      } as Response;
    }) as typeof fetch;
    const request = fetchTextWithTimeout(
      'https://api.example/vod',
      {},
      undefined,
      100
    );
    const failed = expect(request).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    await Promise.resolve();
    jest.advanceTimersByTime(99);
    expect(transportSignal?.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    await failed;
    expect(transportSignal?.aborted).toBe(true);
  });

  it('cancels both the caller and the actual fetch while reading the body', async () => {
    const controller = new AbortController();
    let transportSignal: AbortSignal | undefined;
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      transportSignal = init?.signal as AbortSignal;
      return {
        ok: true,
        text: () => new Promise<string>(() => undefined),
      } as Response;
    }) as typeof fetch;
    const request = fetchTextWithTimeout(
      'https://api.example/vod',
      {},
      controller.signal
    );
    const failed = expect(request).rejects.toMatchObject({
      name: 'AbortError',
    });
    await Promise.resolve();
    controller.abort(abortError());
    await failed;
    expect(transportSignal?.aborted).toBe(true);
  });

  it('cleans up the timer and parent listener after a successful body', async () => {
    const controller = new AbortController();
    let transportSignal: AbortSignal | undefined;
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      transportSignal = init?.signal as AbortSignal;
      return { ok: true, text: async () => 'complete' } as Response;
    }) as typeof fetch;
    await expect(
      fetchTextWithTimeout(
        'https://api.example/vod',
        {},
        controller.signal,
        100
      )
    ).resolves.toBe('complete');
    controller.abort();
    jest.advanceTimersByTime(100);
    expect(transportSignal?.aborted).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not send an already cancelled request', async () => {
    const controller = new AbortController();
    controller.abort(abortError());
    global.fetch = jest.fn() as typeof fetch;
    await expect(
      fetchTextWithTimeout('https://api.example/vod', {}, controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
