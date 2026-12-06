export function abortError(message = 'Request cancelled'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : abortError();
  }
}

/** Bound APIs that cannot accept AbortSignal (for example a Redis SDK read).
 * The late result is consumed but can no longer update the caller's state.
 */
export function awaitWithSignal<T>(
  pending: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason || abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) onAbort();
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
    if (signal.aborted) {
      signal.removeEventListener('abort', onAbort);
      onAbort();
    }
  });
}

/** Owns both its deadline and parent listener; dispose on every completion path. */
export function createRequestScope(parent?: AbortSignal, timeoutMs?: number) {
  const controller = new AbortController();
  const abortFromParent = () =>
    controller.abort(parent?.reason || abortError());
  if (parent?.aborted) abortFromParent();
  else parent?.addEventListener('abort', abortFromParent, { once: true });

  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          const error = new Error('Upstream request timed out');
          error.name = 'TimeoutError';
          controller.abort(error);
        }, timeoutMs);

  return {
    signal: controller.signal,
    abort: () => controller.abort(abortError()),
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer);
      parent?.removeEventListener('abort', abortFromParent);
    },
  };
}

/** The deadline includes response.text(), not just the arrival of response headers. */
export async function fetchTextWithTimeout(
  url: string,
  headers: HeadersInit,
  signal?: AbortSignal,
  timeoutMs = 5000
): Promise<string> {
  const scope = createRequestScope(signal, timeoutMs);
  let onAbort: (() => void) | undefined;
  try {
    throwIfAborted(scope.signal);
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(scope.signal.reason || abortError());
      scope.signal.addEventListener('abort', onAbort, { once: true });
    });
    const readBody = async () => {
      const response = await fetch(url, {
        headers,
        signal: scope.signal,
        // Caching is bounded and explicit below; do not retain signed links in Next's cache.
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`上游请求失败: ${response.status}`);
      return response.text();
    };
    return await Promise.race([readBody(), aborted]);
  } finally {
    if (onAbort) scope.signal.removeEventListener('abort', onAbort);
    scope.dispose();
  }
}
