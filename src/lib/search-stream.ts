import {
  awaitWithSignal,
  createRequestScope,
  throwIfAborted,
} from '@/lib/request-control';
import {
  SEARCH_CLIENT_DEADLINE_MS,
  SearchCompletion,
} from '@/lib/search-types';
import type { SearchResult } from '@/lib/types';

/** Merge incremental source results without moving cards under the pointer. */
export function mergeSearchResults(
  current: SearchResult[],
  incoming: SearchResult[]
): SearchResult[] {
  const results = new Map(
    current.map((item) => [`${item.source}\u0000${item.id}`, item])
  );
  incoming.forEach((item) => {
    if (
      item &&
      typeof item.source === 'string' &&
      typeof item.id === 'string'
    ) {
      results.set(`${item.source}\u0000${item.id}`, item);
    }
  });
  return Array.from(results.values());
}

/** One cancellable reader; its deadline includes connection, headers and body. */
export async function streamSearch(
  query: string,
  signal: AbortSignal,
  onResults: (results: SearchResult[]) => void
): Promise<SearchCompletion> {
  const scope = createRequestScope(signal, SEARCH_CLIENT_DEADLINE_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let cancel: (() => void) | undefined;
  let completion: SearchCompletion = { partial: false };
  let ended = false;
  let receivedResults = 0;
  try {
    throwIfAborted(scope.signal);
    const response = await awaitWithSignal(
      fetch(`/api/search/v2?q=${encodeURIComponent(query.trim())}`, {
        signal: scope.signal,
        cache: 'no-store',
      }),
      scope.signal
    );
    if (!response.ok) throw new Error(`搜索暂时不可用（${response.status}）`);
    if (!response.body) throw new Error('搜索没有返回可读取的数据');

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let cancelled = false;
    cancel = () => {
      if (cancelled) return;
      cancelled = true;
      void reader?.cancel().catch(() => undefined);
    };
    scope.signal.addEventListener('abort', cancel, { once: true });

    const dispatch = (message: string) => {
      const lines = message.split('\n');
      const event = lines
        .find((line) => line.startsWith('event:'))
        ?.slice(6)
        .trim();
      const payload = lines
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (event === 'end') {
        ended = true;
        const data = payload ? JSON.parse(payload) : {};
        completion = { partial: Boolean(data.partial) };
        if (['complete', 'partial', 'unavailable'].includes(data.outcome))
          completion.outcome = data.outcome;
        if (data.summary && typeof data.summary === 'object')
          completion.summary = data.summary;
        return true;
      }
      if (!payload || scope.signal.aborted) return false;
      const data = JSON.parse(payload);
      if (Array.isArray(data.results)) {
        receivedResults += data.results.length;
        onResults(data.results);
      }
      return false;
    };

    while (!scope.signal.aborted) {
      const { value, done } = await awaitWithSignal(
        reader.read(),
        scope.signal
      );
      pending += decoder.decode(value, { stream: !done });
      pending = pending.replace(/\r\n/g, '\n');
      let boundary: number;
      while ((boundary = pending.indexOf('\n\n')) !== -1) {
        const message = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        if (dispatch(message)) return completion;
      }
      if (done) {
        if (pending.trim()) dispatch(pending);
        break;
      }
    }
  } catch (error) {
    if (!scope.signal.aborted) throw error;
    if (!signal.aborted) {
      return {
        partial: true,
        outcome: receivedResults > 0 ? 'partial' : 'unavailable',
      };
    }
  } finally {
    if (cancel) {
      scope.signal.removeEventListener('abort', cancel);
      cancel();
    }
    reader?.releaseLock();
    scope.dispose();
  }
  return { ...completion, partial: completion.partial || !ended };
}
