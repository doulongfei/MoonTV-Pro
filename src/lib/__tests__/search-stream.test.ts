/** @jest-environment node */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { ReadableStream } from 'stream/web';
import { TextEncoder } from 'util';

import { mergeSearchResults, streamSearch } from '@/lib/search-stream';
import { SEARCH_CLIENT_DEADLINE_MS } from '@/lib/search-types';
import type { SearchResult } from '@/lib/types';

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

function response(
  chunks: Uint8Array[],
  onCancel: () => void = () => undefined,
  close = true
) {
  let index = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else if (close) controller.close();
    },
    cancel: onCancel,
  });
  global.fetch = jest.fn(
    async () => ({ ok: true, body } as unknown as Response)
  ) as unknown as typeof fetch;
}
const film = (source: string, id: string, title = '测试影片') =>
  ({
    source,
    id,
    title,
    episodes: ['https://media.invalid/index.m3u8'],
  } as SearchResult);

describe('incremental search transport', () => {
  test('decodes Chinese characters across byte boundaries and preserves end.partial', async () => {
    const item = film('a', '1');
    const bytes = new TextEncoder().encode(
      `data: ${JSON.stringify({
        results: [item],
      })}\r\n\r\nevent: end\r\ndata: {"partial":true}\r\n\r\n`
    );
    response(Array.from(bytes, (byte) => Uint8Array.of(byte)));
    const batches: SearchResult[][] = [];
    const result = await streamSearch(
      '测试',
      new AbortController().signal,
      (items) => batches.push(items)
    );
    expect(batches).toEqual([[item]]);
    expect(result).toEqual({ partial: true });
  });

  test('abort suppresses queued batches and cancels the reader', async () => {
    const cancel = jest.fn();
    const encoder = new TextEncoder();
    response(
      [
        encoder.encode(
          `data: ${JSON.stringify({
            results: [film('a', '1')],
          })}\n\ndata: ${JSON.stringify({ results: [film('b', '1')] })}\n\n`
        ),
      ],
      () => {
        cancel();
      },
      false
    );
    const controller = new AbortController();
    const onResults = jest.fn(() => controller.abort());
    await streamSearch('test', controller.signal, onResults);
    expect(onResults).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test('unexpected EOF is reported as a partial search', async () => {
    response([new TextEncoder().encode('data: {"results":[]}\n\n')]);
    await expect(
      streamSearch('test', new AbortController().signal, () => undefined)
    ).resolves.toEqual({ partial: true });
  });

  test('updates duplicate results without rearranging other sources', () => {
    const a = film('a', '1');
    const b = film('b', '2');
    const updated = { ...a, episodes: [...a.episodes, 'second.m3u8'] };
    expect(mergeSearchResults([a, b], [updated, film('c', '3')])).toEqual([
      updated,
      b,
      film('c', '3'),
    ]);
  });

  test('bounds a connection that never returns headers', async () => {
    jest.useFakeTimers();
    let transportSignal: AbortSignal | undefined;
    global.fetch = jest.fn((_url: unknown, init?: RequestInit) => {
      transportSignal = init?.signal as AbortSignal;
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof fetch;
    const request = streamSearch(
      'test',
      new AbortController().signal,
      () => undefined
    );
    jest.advanceTimersByTime(SEARCH_CLIENT_DEADLINE_MS);
    await expect(request).resolves.toEqual({
      partial: true,
      outcome: 'unavailable',
    });
    expect(transportSignal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('keeps received results when the body stalls until the total deadline', async () => {
    jest.useFakeTimers();
    const cancel = jest.fn();
    const received = jest.fn();
    response(
      [
        new TextEncoder().encode(
          `data: ${JSON.stringify({ results: [film('a', '1')] })}\n\n`
        ),
      ],
      cancel,
      false
    );
    const request = streamSearch(
      'test',
      new AbortController().signal,
      received
    );
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(received).toHaveBeenCalledWith([film('a', '1')]);
    jest.advanceTimersByTime(SEARCH_CLIENT_DEADLINE_MS);
    await expect(request).resolves.toEqual({
      partial: true,
      outcome: 'partial',
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test('preserves the server distinction between unavailable sources and no matches', async () => {
    response([
      new TextEncoder().encode(
        'event: end\ndata: {"partial":true,"outcome":"unavailable","summary":{"failedPages":3}}\n\n'
      ),
    ]);
    await expect(
      streamSearch('test', new AbortController().signal, () => undefined)
    ).resolves.toEqual({
      partial: true,
      outcome: 'unavailable',
      summary: { failedPages: 3 },
    });
  });
});
