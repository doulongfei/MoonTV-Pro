export class SourceRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly uncertain = false,
    readonly code?: string
  ) {
    super(message);
    this.name = 'SourceRequestError';
  }
}

export function sourceOperationId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `source-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** The deadline covers response parsing as well as the initial connection. */
export async function requestSourceManager<T>(
  body?: unknown,
  options: {
    signal?: AbortSignal;
    operationId?: string;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const timer = setTimeout(abort, options.timeoutMs ?? (body ? 45000 : 15000));
  const query = options.operationId
    ? `?operationId=${encodeURIComponent(options.operationId)}`
    : '';
  try {
    const response = await fetch(`/api/admin/sources${query}`, {
      method: body ? 'POST' : 'GET',
      headers: body
        ? { 'Content-Type': 'application/json', Accept: 'application/json' }
        : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    const value = await response.json().catch(() => null);
    if (controller.signal.aborted) throw new Error('deadline');
    if (!response.ok) {
      const message =
        response.status === 401
          ? '登录状态已失效，请重新登录。'
          : response.status === 403
          ? '此页面仅供管理员使用。'
          : response.status === 409 && value?.code === 'REVISION_CONFLICT'
          ? '配置已更新，你的修改已保留。请查看最新配置后重试。'
          : typeof value?.error === 'string'
          ? value.error
          : '暂时无法完成此操作，请稍后重试。';
      throw new SourceRequestError(
        message,
        response.status,
        Boolean(body) &&
          response.status >= 500 &&
          value?.code !== 'STORAGE_REQUIRED',
        typeof value?.code === 'string' ? value.code : undefined
      );
    }
    if (!value || typeof value !== 'object') {
      throw new SourceRequestError(
        '尚未收到完整结果，请重新载入确认。',
        0,
        Boolean(body)
      );
    }
    return value as T;
  } catch (error) {
    if (error instanceof SourceRequestError) throw error;
    if (options.signal?.aborted) {
      throw new DOMException('Request cancelled', 'AbortError');
    }
    throw new SourceRequestError(
      controller.signal.aborted
        ? '请求超时，本次结果尚未确认。'
        : '暂时无法连接，请检查网络后重试。',
      0,
      Boolean(body)
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}
