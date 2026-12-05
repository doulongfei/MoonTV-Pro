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

/** One cancellable SSE reader shared by search and background source discovery. */
export async function streamSearch(
  query: string,
  signal: AbortSignal,
  onResults: (results: SearchResult[]) => void
): Promise<{ partial: boolean }> {
  const response = await fetch(
    `/api/search/v2?q=${encodeURIComponent(query.trim())}`,
    {
      signal,
    }
  );
  if (!response.ok) throw new Error(`搜索暂时不可用（${response.status}）`);
  if (!response.body) throw new Error('搜索没有返回可读取的数据');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let partial = false;
  let ended = false;
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });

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
      partial = payload ? Boolean(JSON.parse(payload).partial) : false;
      return true;
    }
    if (!payload || signal.aborted) return false;
    const data = JSON.parse(payload);
    if (Array.isArray(data.results)) onResults(data.results);
    return false;
  };

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      pending = pending.replace(/\r\n/g, '\n');
      let boundary: number;
      while ((boundary = pending.indexOf('\n\n')) !== -1) {
        const message = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        if (dispatch(message)) return { partial };
      }
      if (done) {
        if (pending.trim()) dispatch(pending);
        break;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return { partial: partial || !ended };
}
