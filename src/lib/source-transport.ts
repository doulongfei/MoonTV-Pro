import { API_CONFIG } from '@/lib/config';

import {
  awaitWithSignal,
  createRequestScope,
  throwIfAborted,
} from './request-control';
import { safeFetchText } from './sources/safe-fetch';

export interface SourceRequestOptions {
  signal: AbortSignal;
  timeoutMs?: number;
  /** Invoked before every real metadata/HTML request, including a fallback. */
  beforeRequest?: () => void;
}

/** Playback and diagnosis share public-address checks, decoding and request headers. */
export async function fetchSourceText(
  url: string,
  kind: 'search' | 'detail',
  options: SourceRequestOptions
) {
  throwIfAborted(options.signal);
  options.beforeRequest?.();
  const timeoutMs = options.timeoutMs ?? 5000;
  const scope = createRequestScope(options.signal, timeoutMs);
  try {
    const result = await awaitWithSignal(
      safeFetchText(url, {
        signal: scope.signal,
        headers: API_CONFIG[kind].headers,
        timeoutMs,
        maxBytes: 2 * 1024 * 1024,
      }),
      scope.signal
    );
    throwIfAborted(scope.signal);
    if (result.status < 200 || result.status >= 300)
      throw new Error(`Source request returned HTTP ${result.status}`);
    return result;
  } catch (error) {
    if (
      !options.signal.aborted &&
      scope.signal.aborted &&
      scope.signal.reason?.name === 'TimeoutError'
    ) {
      const timeout = new Error('读取来源超时');
      timeout.name = 'TimeoutError';
      throw timeout;
    }
    throw error;
  } finally {
    scope.dispose();
  }
}
