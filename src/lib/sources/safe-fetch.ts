import { lookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { createBrotliDecompress, createUnzip } from 'node:zlib';

export class SourceFetchError extends Error {
  constructor(
    message: string,
    readonly code = 'SOURCE_FETCH_FAILED',
    readonly status?: number
  ) {
    super(message);
  }
}

/** Metadata endpoints may be supplied by administrators or external subscriptions. */
export function isPublicAddress(input: string): boolean {
  const address = input.toLowerCase().replace(/^\[|\]$/g, '');
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (family === 6) {
    // Only global unicast; this also rejects mapped IPv4, NAT64, ULA and link-local.
    const words = address.split(':');
    const first = parseInt(words[0], 16);
    const second = parseInt(words[1] || '0', 16);
    return (
      first >= 0x2000 &&
      first <= 0x3fff &&
      first !== 0x2002 &&
      !(first === 0x2001 && (second <= 0x01ff || second === 0x0db8)) &&
      !(first === 0x3fff && second <= 0x0fff)
    );
  }
  return false;
}

export function validatePublicUrl(input: string): URL {
  if (typeof input !== 'string' || input.length > 4096)
    throw new SourceFetchError('地址过长或无效', 'INVALID_URL');
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SourceFetchError('请输入完整的 HTTP(S) 地址', 'INVALID_URL');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    !url.hostname
  ) {
    throw new SourceFetchError(
      '只支持不含登录凭据的 HTTP(S) 地址',
      'INVALID_URL'
    );
  }
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (
    host === 'localhost' ||
    (!host.includes('.') && !isIP(host)) ||
    /\.(localhost|local|internal|home|lan|invalid|test)$/.test(host) ||
    (isIP(host) && !isPublicAddress(host))
  ) {
    throw new SourceFetchError('来源地址必须是公网地址', 'PRIVATE_ADDRESS');
  }
  url.hash = '';
  return url;
}

export interface SafeFetchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
}

export interface SafeFetchResult {
  text: string;
  url: string;
  status: number;
  contentType: string;
  elapsedMs: number;
  bytes: number;
}

export async function safeFetchText(
  input: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const started = Date.now();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(
    abort,
    Math.max(1, Math.min(options.timeoutMs ?? 10000, 30000))
  );
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  const maxBytes = Math.max(
    1,
    Math.min(options.maxBytes ?? 2 * 1024 * 1024, 4 * 1024 * 1024)
  );
  const signal = controller.signal;
  function cancelled(): SourceFetchError {
    const timeout =
      !options.signal?.aborted ||
      options.signal.reason?.name === 'TimeoutError';
    const error = new SourceFetchError(
      timeout ? '连接超时' : '请求已取消',
      'ABORTED'
    );
    error.name = timeout ? 'TimeoutError' : 'AbortError';
    return error;
  }
  async function bounded<T>(promise: Promise<T>): Promise<T> {
    if (signal.aborted) throw cancelled();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(cancelled());
      signal.addEventListener('abort', onAbort, { once: true });
      promise
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', onAbort));
    });
  }
  try {
    let url = validatePublicUrl(input);
    for (let redirect = 0; redirect <= 3; redirect++) {
      if (signal.aborted) throw cancelled();
      const hostname = url.hostname.replace(/^\[|\]$/g, '');
      let addresses: { address: string; family: number }[];
      try {
        addresses = isIP(hostname)
          ? [{ address: hostname, family: isIP(hostname) }]
          : await bounded(lookup(hostname, { all: true, verbatim: true }));
      } catch (error) {
        if (error instanceof SourceFetchError) throw error;
        throw new SourceFetchError('域名解析失败', 'DNS_FAILED');
      }
      if (
        !addresses.length ||
        addresses.some((entry) => !isPublicAddress(entry.address))
      ) {
        throw new SourceFetchError(
          '来源解析到非公网地址，已停止访问',
          'PRIVATE_ADDRESS'
        );
      }
      const pinned =
        addresses.find((entry) => entry.family === 4) ?? addresses[0];
      const response = await new Promise<{
        location?: string;
        result?: SafeFetchResult;
      }>((resolve, reject) => {
        const headers: Record<string, string> = {
          'User-Agent': 'MoonTV-Pro/SourceCheck',
          Accept: 'application/json,text/plain,*/*',
          'Accept-Encoding': 'identity',
        };
        Object.entries(options.headers ?? {}).forEach(([key, value]) => {
          if (
            !/^(host|cookie|authorization|proxy-authorization|connection|accept-encoding)$/i.test(
              key
            )
          )
            headers[key] = value;
        });
        const transport = url.protocol === 'https:' ? https : http;
        const req = transport.request(
          url,
          {
            method: 'GET',
            headers,
            agent: false,
            family: pinned.family,
            // Pin the validated answer; the transport must not perform a second DNS lookup.
            lookup: (_host, _options, callback) =>
              callback(null, pinned.address, pinned.family),
            signal,
          },
          (res) => {
            const status = res.statusCode ?? 0;
            if ([301, 302, 303, 307, 308].includes(status)) {
              const location = res.headers.location;
              res.destroy();
              if (!location)
                reject(
                  new SourceFetchError('跳转地址缺失', 'INVALID_REDIRECT')
                );
              else resolve({ location });
              return;
            }
            if (status < 200 || status >= 300) {
              res.destroy();
              reject(
                new SourceFetchError(
                  `来源返回 HTTP ${status}`,
                  'HTTP_ERROR',
                  status
                )
              );
              return;
            }
            if (Number(res.headers['content-length'] ?? 0) > maxBytes) {
              res.destroy();
              reject(
                new SourceFetchError('返回内容超过检查上限', 'BODY_TOO_LARGE')
              );
              return;
            }
            const encoding = String(
              res.headers['content-encoding'] ?? 'identity'
            ).toLowerCase();
            const decoder = ['gzip', 'deflate'].includes(encoding)
              ? createUnzip()
              : encoding === 'br'
              ? createBrotliDecompress()
              : undefined;
            if (encoding !== 'identity' && !decoder) {
              res.destroy();
              reject(
                new SourceFetchError(
                  '来源使用不支持的文本压缩格式',
                  'UNSUPPORTED_ENCODING'
                )
              );
              return;
            }
            let wireBytes = 0;
            if (decoder)
              res.on('data', (chunk: Buffer) => {
                wireBytes += chunk.length;
                if (wireBytes > maxBytes) {
                  res.destroy();
                  decoder.destroy();
                  reject(
                    new SourceFetchError(
                      '返回内容超过检查上限',
                      'BODY_TOO_LARGE'
                    )
                  );
                }
              });
            const body = decoder ? res.pipe(decoder) : res;
            const chunks: Buffer[] = [];
            let bytes = 0;
            body.on('data', (chunk: Buffer) => {
              bytes += chunk.length;
              if (bytes > maxBytes) {
                res.destroy();
                decoder?.destroy();
                reject(
                  new SourceFetchError('返回内容超过检查上限', 'BODY_TOO_LARGE')
                );
              } else chunks.push(chunk);
            });
            body.on('end', () =>
              resolve({
                result: {
                  text: Buffer.concat(chunks).toString('utf8'),
                  url: url.toString(),
                  status,
                  contentType: String(res.headers['content-type'] ?? ''),
                  elapsedMs: Date.now() - started,
                  bytes,
                },
              })
            );
            body.on('error', () =>
              reject(
                signal.aborted
                  ? cancelled()
                  : new SourceFetchError('读取来源失败')
              )
            );
            res.on('error', () => {
              decoder?.destroy();
              reject(
                signal.aborted
                  ? cancelled()
                  : new SourceFetchError('读取来源失败')
              );
            });
            res.on('aborted', () => {
              decoder?.destroy();
              reject(
                signal.aborted
                  ? cancelled()
                  : new SourceFetchError('来源提前关闭连接')
              );
            });
          }
        );
        req.on('error', () =>
          reject(
            signal.aborted
              ? cancelled()
              : new SourceFetchError('无法连接来源', 'CONNECT_FAILED')
          )
        );
        req.end();
      });
      if (response.result) return response.result;
      if (redirect === 3)
        throw new SourceFetchError(
          '跳转次数超过检查上限',
          'TOO_MANY_REDIRECTS'
        );
      url = validatePublicUrl(
        new URL(response.location as string, url).toString()
      );
    }
    throw new SourceFetchError('无法读取来源');
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
}
