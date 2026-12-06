import JSON5 from 'json5';
import { createHash } from 'node:crypto';

import { analyzeImportedSourceCompatibility } from './capability';
import { validatePublicUrl } from './safe-fetch';
import type {
  ImportEntry,
  ManagedSource,
  SourceCandidate,
  SourceCatalog,
  SourceOrigin,
} from './types';

export class SourceRequestError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code = 'SOURCE_REQUEST_FAILED'
  ) {
    super(message);
  }
}
export const sourceId = (prefix: string, value: string) =>
  `${prefix}_${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
export function endpointIdentity(input: string): string {
  const url = validatePublicUrl(input.trim());
  ['ac', 'wd', 'pg', 'ids'].forEach((key) => url.searchParams.delete(key));
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/(\/api\.php\/provide\/vod)\/$/i, '$1');
  return url.toString();
}
export function sameEndpoint(a: string, b: string): boolean {
  try {
    return endpointIdentity(a) === endpointIdentity(b);
  } catch {
    return a === b;
  }
}
export function cleanName(input: unknown, fallback = ''): string {
  if (typeof input !== 'string') return fallback;
  return input.trim().slice(0, 100);
}
export function mergeOrigins(
  existing: SourceOrigin[],
  next: SourceOrigin[]
): SourceOrigin[] {
  const result = existing.map((origin) => ({ ...origin }));
  for (const origin of next) {
    const found = result.findIndex(
      (entry) =>
        entry.kind === origin.kind &&
        entry.channelId === origin.channelId &&
        entry.url === origin.url
    );
    if (found >= 0) result[found] = { ...result[found], ...origin };
    else result.push(origin);
  }
  return result.slice(-20);
}
type RawEntry = {
  name?: unknown;
  api?: unknown;
  detail?: unknown;
  key?: unknown;
  type?: unknown;
};
function extractEntries(value: unknown): RawEntry[] {
  if (Array.isArray(value))
    return value.map((row) =>
      typeof row === 'string' ? { api: row } : (row as RawEntry)
    );
  if (!value || typeof value !== 'object')
    throw new SourceRequestError('导入内容应为来源列表或 JSON 配置');
  const data = value as Record<string, unknown>;
  if (data.api) return [data];
  for (const key of ['sites', 'sources', 'SourceConfig'])
    if (Array.isArray(data[key])) return extractEntries(data[key]);
  const map = data.api_site ?? data;
  if (!map || typeof map !== 'object' || Array.isArray(map))
    throw new SourceRequestError('未找到可识别的来源列表');
  return Object.entries(map as Record<string, unknown>).map(([key, row]) =>
    typeof row === 'string'
      ? { key, name: key, api: row }
      : { ...(row as RawEntry), key }
  );
}
export function parseSourceInput(input: string, name?: string): ImportEntry[] {
  if (typeof input !== 'string' || !input.trim())
    throw new SourceRequestError('请填写来源地址或配置内容');
  if (Buffer.byteLength(input) > 512 * 1024)
    throw new SourceRequestError('导入内容不能超过 512 KB');
  const trimmed = input.trim().replace(/^\uFEFF/, '');
  let raw: RawEntry[];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      raw = extractEntries(JSON5.parse(trimmed));
    } catch (error) {
      if (error instanceof SourceRequestError) throw error;
      throw new SourceRequestError('JSON 格式有误，请检查后重试');
    }
  } else {
    raw = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('//'))
      .map((line) => {
        const match = line.match(/^(.*?)\s*[,，|]\s*(https?:\/\/.*)$/i);
        return match ? { name: match[1], api: match[2] } : { name, api: line };
      });
  }
  if (raw.length > 500)
    throw new SourceRequestError('单次最多导入 500 个来源，请分批操作');
  return raw.map((item, index) => {
    const row = item && typeof item === 'object' ? item : {};
    const api = typeof row.api === 'string' ? row.api.trim() : '';
    const entry: ImportEntry = {
      entryId: sourceId('entry', `${index}:${api}`),
      name: cleanName(row.name),
      api,
      detail: typeof row.detail === 'string' ? row.detail.trim() : undefined,
      key: typeof row.key === 'string' ? row.key.trim() : undefined,
      kind: 'new',
    };
    if (row.type !== undefined) {
      if (
        !(
          (typeof row.type === 'number' && Number.isSafeInteger(row.type)) ||
          (typeof row.type === 'string' && row.type.length <= 32)
        )
      )
        return {
          ...entry,
          kind: 'invalid',
          reason: '来源 type 字段格式不正确',
        };
      entry.importMetadata = { type: row.type };
    }
    const compatibility = analyzeImportedSourceCompatibility(
      api,
      entry.importMetadata
    );
    entry.compatibility = compatibility;
    entry.protocol = compatibility.protocol;
    if (!compatibility.supported) {
      return {
        ...entry,
        kind: ['tvbox-spider', 'script'].includes(compatibility.kind)
          ? 'unsupported'
          : 'invalid',
        reason: compatibility.description,
      };
    }
    try {
      const url = validatePublicUrl(api);
      entry.api = url.toString();
      entry.name ||= url.hostname;
      if (entry.detail)
        entry.detail = validatePublicUrl(entry.detail).toString();
    } catch (error) {
      return {
        ...entry,
        kind: 'invalid',
        reason: error instanceof Error ? error.message : '来源地址无效',
      };
    }
    return entry;
  });
}

/** Reconcile against every management state: archived records still own their identity. */
export function classifyEntry(
  entry: ImportEntry,
  catalog: SourceCatalog
): ImportEntry {
  if (entry.kind === 'invalid' || entry.kind === 'unsupported') return entry;
  const compatibility = analyzeImportedSourceCompatibility(
    entry.api,
    entry.importMetadata
  );
  if (!compatibility.supported)
    return {
      ...entry,
      kind: 'unsupported',
      compatibility,
      reason: compatibility.description,
    };
  entry = { ...entry, compatibility, protocol: compatibility.protocol };
  const existing = catalog.sources.find((source) =>
    sameEndpoint(source.api, entry.api)
  );
  if (existing)
    return {
      ...entry,
      kind: 'duplicate',
      existingKey: existing.key,
      reason: `已接入：${existing.name}（${
        existing.state === 'archived'
          ? '已归档'
          : existing.state === 'paused'
          ? '暂停推荐'
          : '使用中'
      }）`,
    };
  const keyed =
    entry.key && catalog.sources.find((source) => source.key === entry.key);
  if (keyed)
    return {
      ...entry,
      kind: 'update',
      existingKey: keyed.key,
      reason: '相同来源编号出现新地址；请在详情确认目录一致后替换',
    };
  return { ...entry, kind: 'new' };
}

/** Call after classifyEntry so discovery budgets and insertion share an identity. */
export function findMatchingSourceCandidate(
  catalog: SourceCatalog,
  entry: ImportEntry
): SourceCandidate | undefined {
  if (entry.kind === 'invalid') return undefined;
  return catalog.candidates.find((candidate) => {
    if (!sameEndpoint(candidate.api, entry.api)) return false;
    const previousCompatibility = analyzeImportedSourceCompatibility(
      candidate.api,
      candidate.importMetadata
    );
    if (entry.kind !== 'unsupported') return previousCompatibility.supported;
    // The same crawler identifier can describe unrelated TVBox entries. It is
    // not an endpoint identity; retain separate named/keyed original entries.
    return (
      !previousCompatibility.supported &&
      (entry.key
        ? candidate.suggestedKey === entry.key
        : candidate.name === (entry.name || '未命名来源')) &&
      String(candidate.importMetadata?.type ?? '') ===
        String(entry.importMetadata?.type ?? '')
    );
  });
}

export function upsertCandidate(
  catalog: SourceCatalog,
  entry: ImportEntry,
  origin: SourceOrigin,
  now: number
): SourceCandidate | undefined {
  if (entry.kind === 'invalid') return undefined;
  const classified = classifyEntry(entry, catalog);
  const existing = findMatchingSourceCandidate(catalog, classified);
  if (existing) {
    existing.origins = mergeOrigins(existing.origins, [origin]);
    existing.lastSeenAt = now;
    existing.existingKey = classified.existingKey;
    if (classified.kind === 'duplicate') existing.state = 'connected';
    const explicitType = entry.importMetadata?.type;
    if (
      origin.kind === 'manual' &&
      classified.kind === 'new' &&
      existing.state === 'unsupported' &&
      explicitType !== undefined &&
      [0, 1, '0', '1'].includes(explicitType) &&
      (!existing.importMetadata ||
        String(existing.importMetadata.type) === String(explicitType))
    ) {
      // An explicit manual format correction can repair legacy imports whose
      // type was discarded. Subscriptions and ignored decisions cannot do this.
      existing.importMetadata = { type: explicitType };
      existing.compatibility = classified.compatibility;
      existing.protocol = classified.protocol;
      existing.state = 'pending';
      existing.version++;
      existing.diagnostic = undefined;
      existing.message = '格式已重新确认，请检查接口后接入。';
      existing.updatedAt = now;
    }
    // Repeated discovery never overwrites an ignored decision or manual name.
    return existing;
  }
  if (catalog.candidates.length >= 1000)
    throw new SourceRequestError(
      '候选已达到 1000 条，请先处理已有候选',
      409,
      'CANDIDATE_LIMIT'
    );
  const candidate: SourceCandidate = {
    id: sourceId(
      'candidate',
      classified.kind === 'unsupported'
        ? JSON.stringify([
            entry.api,
            entry.key || entry.name,
            String(entry.importMetadata?.type ?? ''),
          ])
        : endpointIdentity(entry.api)
    ),
    name: entry.name || '未命名来源',
    api: entry.api,
    detail: entry.detail,
    suggestedKey: entry.key,
    state:
      classified.kind === 'duplicate'
        ? 'connected'
        : classified.kind === 'unsupported'
        ? 'unsupported'
        : 'pending',
    protocol:
      classified.kind === 'unsupported' ? undefined : classified.protocol,
    compatibility: classified.compatibility,
    importMetadata: entry.importMetadata,
    version: 1,
    existingKey: classified.existingKey,
    message: classified.reason,
    origins: [origin],
    firstSeenAt: now,
    lastSeenAt: now,
    updatedAt: now,
  };
  catalog.candidates.push(candidate);
  return candidate;
}

export function sourceFromCandidate(
  candidate: SourceCandidate,
  catalog: SourceCatalog,
  state: 'active' | 'paused',
  now: number
): ManagedSource {
  let key =
    candidate.suggestedKey &&
    /^[a-zA-Z0-9_-]{1,100}$/.test(candidate.suggestedKey)
      ? candidate.suggestedKey
      : sourceId('source', endpointIdentity(candidate.api));
  if (catalog.sources.some((source) => source.key === key))
    key = sourceId('source', endpointIdentity(candidate.api));
  return {
    key,
    name: candidate.name,
    api: candidate.api,
    detail: candidate.detail,
    from: 'custom',
    state,
    protocol:
      candidate.protocol ||
      analyzeImportedSourceCompatibility(
        candidate.api,
        candidate.importMetadata
      ).protocol ||
      'maccms-json',
    compatibility: candidate.compatibility,
    importMetadata: candidate.importMetadata,
    version: 1,
    createdAt: now,
    updatedAt: now,
    origins: candidate.origins,
    diagnostic: candidate.diagnostic
      ? { ...candidate.diagnostic, version: 1 }
      : undefined,
  };
}
