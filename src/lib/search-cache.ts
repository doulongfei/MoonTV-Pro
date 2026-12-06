import { abortError, throwIfAborted } from './request-control';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  bytes: number;
}

interface PendingRequest<T> {
  controller: AbortController;
  promise: Promise<T>;
  subscribers: number;
  settled: boolean;
}

/** Instance-local, bounded metadata cache. It is never an authorization cache. */
export class SearchRequestCache<T> {
  private entries = new Map<string, CacheEntry<T>>();
  private pending = new Map<string, PendingRequest<T>>();
  private bytes = 0;

  constructor(
    private readonly maxEntries = 128,
    private readonly maxBytes = 4 * 1024 * 1024
  ) {}

  private remove(key: string) {
    const entry = this.entries.get(key);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(key);
  }

  invalidate(key: string) {
    this.remove(key);
    const pending = this.pending.get(key);
    this.pending.delete(key);
    pending?.controller.abort(abortError('Cached request invalidated'));
  }

  private save(key: string, value: T, ttlMs: number) {
    if (ttlMs <= 0) return;
    const bytes = JSON.stringify(value).length * 2;
    // Large season lists may still be returned, but should not occupy the whole cache.
    if (bytes > Math.min(this.maxBytes, 512 * 1024)) return;
    this.remove(key);
    for (const [candidate, entry] of Array.from(this.entries)) {
      if (entry.expiresAt <= Date.now()) this.remove(candidate);
    }
    while (
      this.entries.size >= this.maxEntries ||
      this.bytes + bytes > this.maxBytes
    ) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) return;
      this.remove(oldest);
    }
    this.entries.set(key, { value, bytes, expiresAt: Date.now() + ttlMs });
    this.bytes += bytes;
  }

  get(
    key: string,
    loader: (signal: AbortSignal) => Promise<T>,
    options: {
      signal?: AbortSignal;
      ttl: (value: T) => number;
      /** Ignore both retained data and an older in-flight request. */
      fresh?: boolean;
    }
  ): Promise<T> {
    try {
      throwIfAborted(options.signal);
    } catch (error) {
      return Promise.reject(error);
    }

    if (options.fresh) this.remove(key);
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return Promise.resolve(cached.value);
    }
    if (cached) this.remove(key);

    let pending = options.fresh ? undefined : this.pending.get(key);
    if (!pending || pending.controller.signal.aborted) {
      const controller = new AbortController();
      const created: PendingRequest<T> = {
        controller,
        subscribers: 0,
        settled: false,
        promise: Promise.resolve().then(() => {
          throwIfAborted(controller.signal);
          return loader(controller.signal);
        }),
      };
      created.promise = created.promise
        .then((value) => {
          // A forced refresh replaces the owner; its predecessor must not put
          // an old address back into the cache when it completes later.
          if (!controller.signal.aborted && this.pending.get(key) === created)
            this.save(key, value, options.ttl(value));
          return value;
        })
        .finally(() => {
          created.settled = true;
          if (this.pending.get(key) === created) this.pending.delete(key);
        });
      this.pending.set(key, created);
      pending = created;
    }

    const shared = pending;
    shared.subscribers++;
    return new Promise<T>((resolve, reject) => {
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        options.signal?.removeEventListener('abort', onAbort);
        shared.subscribers--;
        // One cancelled browser must not cancel another browser's shared request.
        if (!shared.settled && shared.subscribers === 0) {
          shared.controller.abort(abortError());
          if (this.pending.get(key) === shared) this.pending.delete(key);
        }
      };
      const onAbort = () => {
        if (released) return;
        release();
        reject(options.signal?.reason || abortError());
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      shared.promise.then(
        (value) => {
          if (released) return;
          release();
          resolve(value);
        },
        (error) => {
          if (released) return;
          release();
          reject(error);
        }
      );
      if (options.signal?.aborted) onAbort();
    });
  }
}

/** Unknown query tokens may expire at any moment; coalesce them but do not retain them. */
export function metadataCacheTtl(results: { episodes: string[] }[]): number {
  if (!results.length) return 2000;
  const containsQuery = results.some((result) =>
    result.episodes.some((episode) => {
      try {
        const url = new URL(episode);
        return !!url.search || !!url.hash;
      } catch {
        return true;
      }
    })
  );
  return containsQuery ? 0 : 30000;
}
