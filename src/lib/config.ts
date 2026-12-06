import type { AdminConfig } from './admin.types';
import { getStorage } from './db';
import {
  awaitWithSignal,
  createRequestScope,
  throwIfAborted,
} from './request-control';
import runtimeConfig from './runtime';
import { SearchRequestCache } from './search-cache';
import { unsupportedSourceReason } from './sources/capability';
import type { AdminAccountChange } from './types';

export interface ApiSite {
  key: string;
  api: string;
  name: string;
  detail?: string;
  state?: 'active' | 'paused' | 'archived';
}

interface ConfigFileStruct {
  cache_time?: number;
  api_site: Record<string, ApiSite>;
}

export const API_CONFIG = {
  search: {
    path: '?ac=videolist&wd=',
    pagePath: '?ac=videolist&wd={query}&pg={page}',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  },
  detail: {
    path: '?ac=videolist&ids=',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  },
};

const CACHE_TTL = 60_000;
const CONFIG_DEADLINE_MS = 6000;
let memoryCache: { data: AdminConfig | null; timestamp: number } = {
  data: null,
  timestamp: 0,
};
const configRequests = new SearchRequestCache<AdminConfig>(1);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeSnapshot);
    Object.freeze(value);
  }
  return value;
}

export function invalidateConfigCache(): void {
  memoryCache = { data: null, timestamp: 0 };
  configRequests.invalidate('configuration');
}

function readFileConfig(): ConfigFileStruct {
  if (process.env.DOCKER_ENV === 'true') {
    // Dynamic require keeps filesystem access out of non-Docker bundles.
    // eslint-disable-next-line no-eval, @typescript-eslint/no-implied-eval
    const dynamicRequire = eval('require') as NodeRequire;
    const fs = dynamicRequire('fs') as typeof import('fs');
    const path = dynamicRequire('path') as typeof import('path');
    return JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'config.json'), 'utf8')
    ) as ConfigFileStruct;
  }
  return runtimeConfig as unknown as ConfigFileStruct;
}

function defaultSiteConfig(file = readFileConfig()): AdminConfig['SiteConfig'] {
  return {
    SiteName: process.env.SITE_NAME || 'MoonTV',
    Announcement:
      process.env.ANNOUNCEMENT ||
      '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。',
    SearchDownstreamMaxPage:
      Number(process.env.NEXT_PUBLIC_SEARCH_MAX_PAGE) || 5,
    SiteInterfaceCacheTime: file.cache_time || 7200,
    ImageProxy: process.env.NEXT_PUBLIC_IMAGE_PROXY || '',
    SearchConcurrencyLimit: 20,
  };
}

function defaultSources(file = readFileConfig()): AdminConfig['SourceConfig'] {
  return Object.entries(file.api_site || {}).map(([key, source]) => ({
    key,
    name: source.name,
    api: source.api,
    ...(source.detail ? { detail: source.detail } : {}),
    from: 'config',
    disabled: false,
  }));
}

function initialConfig(usernames: string[] = []): AdminConfig {
  const owner = process.env.USERNAME;
  const users: AdminConfig['UserConfig']['Users'] = Array.from(
    new Set(usernames)
  )
    .filter((username) => username !== owner)
    .map((username) => ({ username, role: 'user' }));
  if (owner) users.unshift({ username: owner, role: 'owner' });
  return {
    schemaRevision: 0,
    SiteConfig: defaultSiteConfig(),
    UserConfig: {
      AllowRegister: process.env.NEXT_PUBLIC_ENABLE_REGISTER === 'true',
      Users: users,
    },
    SourceConfig: defaultSources(),
  };
}

/** Normalize a private copy only. Reads never reconcile or rewrite a stored document. */
function normalizeSnapshot(config: AdminConfig): AdminConfig {
  const copy = clone(config);
  return freezeSnapshot({
    ...copy,
    schemaRevision: copy.schemaRevision ?? 0,
    SiteConfig: { ...defaultSiteConfig(), ...copy.SiteConfig },
    UserConfig: {
      ...copy.UserConfig,
      AllowRegister:
        typeof copy.UserConfig?.AllowRegister === 'boolean'
          ? copy.UserConfig.AllowRegister
          : process.env.NEXT_PUBLIC_ENABLE_REGISTER === 'true',
      Users: Array.isArray(copy.UserConfig?.Users) ? copy.UserConfig.Users : [],
    },
    SourceConfig: Array.isArray(copy.SourceConfig) ? copy.SourceConfig : [],
  });
}

async function readSnapshot(signal: AbortSignal): Promise<AdminConfig> {
  throwIfAborted(signal);
  if (
    (process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage') === 'localstorage'
  ) {
    return normalizeSnapshot(initialConfig());
  }
  const storage = getStorage();
  const stored = await awaitWithSignal(storage.getAdminConfig(), signal);
  throwIfAborted(signal);
  if (stored) return normalizeSnapshot(stored);

  // Only an absent document may be initialized. A second initializer receives
  // the winner instead of overwriting its users or permissions.
  const usernames = await awaitWithSignal(storage.getAllUsers(), signal);
  throwIfAborted(signal);
  const result = await awaitWithSignal(
    storage.compareAndSetDocument(
      'admin-config',
      null,
      initialConfig(usernames)
    ),
    signal
  );
  throwIfAborted(signal);
  if (!result.document) throw new Error('初始化配置失败，请重试');
  return normalizeSnapshot(result.document);
}

/** Normal viewing reads are coalesced and bounded; cached snapshots are immutable. */
export function getConfig(signal?: AbortSignal): Promise<AdminConfig> {
  return configRequests.get(
    'configuration',
    async (sharedSignal) => {
      const scope = createRequestScope(sharedSignal, CONFIG_DEADLINE_MS);
      try {
        throwIfAborted(scope.signal);
        if (
          memoryCache.data &&
          Date.now() - memoryCache.timestamp < CACHE_TTL
        ) {
          return memoryCache.data;
        }
        const config = await readSnapshot(scope.signal);
        throwIfAborted(scope.signal);
        memoryCache = { data: config, timestamp: Date.now() };
        return config;
      } finally {
        scope.dispose();
      }
    },
    { signal, ttl: () => 0 }
  );
}

/** Administrative authorization must not reuse the public 60-second cache. */
export async function getConfigFresh(
  signal?: AbortSignal
): Promise<AdminConfig> {
  const scope = createRequestScope(signal, CONFIG_DEADLINE_MS);
  try {
    return await readSnapshot(scope.signal);
  } finally {
    scope.dispose();
  }
}

export class ConfigConflictError extends Error {
  readonly status = 409;
  readonly code = 'CONFIG_CONFLICT';
  constructor(readonly latestRevision: number) {
    super('配置已被其他操作更新，请重新加载后重试');
  }
}

/** The mutator receives a private draft. Failure/conflict can never poison a reader's snapshot. */
export async function updateAdminConfig(
  mutate: (draft: AdminConfig) => void,
  options: {
    expectedRevision?: number;
    signal?: AbortSignal;
    account?: AdminAccountChange;
  } = {}
): Promise<AdminConfig> {
  const scope = createRequestScope(options.signal, CONFIG_DEADLINE_MS);
  try {
    const current = await readSnapshot(scope.signal);
    const revision = current.schemaRevision ?? 0;
    if (
      options.expectedRevision !== undefined &&
      options.expectedRevision !== revision
    ) {
      throw new ConfigConflictError(revision);
    }
    const draft = clone(current);
    mutate(draft);
    throwIfAborted(scope.signal);
    const result = await awaitWithSignal(
      options.account
        ? getStorage().compareAndSetAdminAccount(
            revision,
            draft,
            options.account,
            scope.signal
          )
        : getStorage().compareAndSetDocument('admin-config', revision, draft),
      scope.signal
    );
    throwIfAborted(scope.signal);
    if (!result.applied || !result.document) {
      throw new ConfigConflictError(result.document?.schemaRevision ?? 0);
    }
    invalidateConfigCache();
    return normalizeSnapshot(result.document);
  } finally {
    scope.dispose();
  }
}

/** One-time input for the independent source-catalog migration; never calls that repository. */
export async function getLegacySourceConfig(
  signal?: AbortSignal
): Promise<AdminConfig['SourceConfig']> {
  const config = await getConfigFresh(signal);
  const sources = clone(config.SourceConfig);
  const existing = new Set(sources.map((source) => source.key));
  defaultSources().forEach((source) => {
    if (!existing.has(source.key)) sources.push(source);
  });
  return sources;
}

/** Site defaults only: source identities, roles, bans and user data are never reset. */
export async function resetConfig(
  options: { expectedRevision?: number; signal?: AbortSignal } = {}
): Promise<AdminConfig> {
  return updateAdminConfig((draft) => {
    draft.SiteConfig = defaultSiteConfig();
  }, options);
}

export async function getCacheTime(): Promise<number> {
  return (await getConfig()).SiteConfig.SiteInterfaceCacheTime || 7200;
}

/** Legacy projection retained for callers outside the source-management path. */
export function availableApiSites(config: AdminConfig): ApiSite[] {
  return config.SourceConfig.filter(
    (source) => !source.disabled && !unsupportedSourceReason(source.api)
  ).map((source) => ({
    key: source.key,
    name: source.name,
    api: source.api,
    detail: source.detail,
    state: 'active',
  }));
}

export async function getAvailableApiSites(
  signal?: AbortSignal
): Promise<ApiSite[]> {
  const { getSourceCatalog } = await import('./sources/repository');
  const catalog = await getSourceCatalog(signal);
  return catalog.sources
    .filter((source) => source.state === 'active' && !source.unsupportedReason)
    .map((source) => ({
      key: source.key,
      name: source.name,
      api: source.api,
      detail: source.detail,
      state: source.state,
    }));
}

export async function getDetailApiSite(
  sourceKey: string,
  signal?: AbortSignal
): Promise<{
  site?: ApiSite;
  state: 'active' | 'paused' | 'archived' | 'missing';
}> {
  const { getSourceCatalog } = await import('./sources/repository');
  const source = (await getSourceCatalog(signal)).sources.find(
    (entry) => entry.key === sourceKey
  );
  if (!source) return { state: 'missing' };
  if (source.state === 'archived') return { state: 'archived' };
  return {
    state: source.state,
    site: {
      key: source.key,
      name: source.name,
      api: source.api,
      detail: source.detail,
      state: source.state,
    },
  };
}
