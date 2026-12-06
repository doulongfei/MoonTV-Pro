/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-function */
'use client';

/**
 * 仅在浏览器端使用的数据库工具，目前基于 localStorage 实现。
 * 之所以单独拆分文件，是为了避免在客户端 bundle 中引入 `fs`, `path` 等 Node.js 内置模块，
 * 从而解决诸如 "Module not found: Can't resolve 'fs'" 的问题。
 *
 * 功能：
 * 1. 获取全部播放记录（getAllPlayRecords）。
 * 2. 保存播放记录（savePlayRecord）。
 * 3. D1 存储模式下的混合缓存策略，提升用户体验。
 *
 * 如后续需要在客户端读取收藏等其它数据，可按同样方式在此文件中补充实现。
 */

import { getAuthInfoFromBrowserCookie } from './auth';
import {
  preserveRecordPresentation,
  splitRecordKey,
} from './continue-watching';
import { FavoriteSync } from './favorite-sync';
import type { PlayRecordLoadResult } from './play-record-sync';
import { fetchRecordResponse, PlayRecordSync } from './play-record-sync';
import type { Favorite, PlayRecord } from './types';
export type { Favorite, PlayRecord } from './types';

// ---- 缓存数据结构 ----
interface CacheData<T> {
  data: T;
  timestamp: number;
  version: string;
}

interface UserCacheStore {
  playRecords?: CacheData<Record<string, PlayRecord>>;
  favorites?: CacheData<Record<string, Favorite>>;
  searchHistory?: CacheData<string[]>;
}

// ---- 常量 ----
const PLAY_RECORDS_KEY = 'moontv_play_records';
const FAVORITES_KEY = 'moontv_favorites';
const SEARCH_HISTORY_KEY = 'moontv_search_history';

// 缓存相关常量
const CACHE_PREFIX = 'moontv_cache_';
const CACHE_VERSION = '1.0.0';
const CACHE_EXPIRE_TIME = 60 * 60 * 1000; // 一小时缓存过期

// ---- 环境变量 ----
const STORAGE_TYPE = (() => {
  const raw =
    (typeof window !== 'undefined' &&
      (window as any).RUNTIME_CONFIG?.STORAGE_TYPE) ||
    (process.env.STORAGE_TYPE as 'localstorage' | 'redis' | 'd1' | undefined) ||
    'localstorage';
  return raw;
})();

// ---------------- 搜索历史相关常量 ----------------
// 搜索历史最大保存条数
const SEARCH_HISTORY_LIMIT = 20;

// ---- 缓存管理器 ----
class HybridCacheManager {
  private static instance: HybridCacheManager;

  static getInstance(): HybridCacheManager {
    if (!HybridCacheManager.instance) {
      HybridCacheManager.instance = new HybridCacheManager();
    }
    return HybridCacheManager.instance;
  }

  /**
   * 获取当前用户名
   */
  private getCurrentUsername(): string | null {
    const authInfo = getAuthInfoFromBrowserCookie();
    return authInfo?.username || null;
  }

  /**
   * 生成用户专属的缓存key
   */
  private getUserCacheKey(username: string): string {
    return `${CACHE_PREFIX}${username}`;
  }

  /**
   * 获取用户缓存数据
   */
  private getUserCache(username: string): UserCacheStore {
    if (typeof window === 'undefined') return {};

    try {
      const cacheKey = this.getUserCacheKey(username);
      const cached = localStorage.getItem(cacheKey);
      return cached ? JSON.parse(cached) : {};
    } catch (error) {
      console.warn('获取用户缓存失败:', error);
      return {};
    }
  }

  /**
   * 保存用户缓存数据
   */
  private saveUserCache(username: string, cache: UserCacheStore): void {
    if (typeof window === 'undefined') return;

    try {
      const cacheKey = this.getUserCacheKey(username);
      localStorage.setItem(cacheKey, JSON.stringify(cache));
    } catch (error) {
      console.warn('保存用户缓存失败:', error);
    }
  }

  /**
   * 检查缓存是否有效
   */
  private isCacheValid<T>(cache: CacheData<T>): boolean {
    const now = Date.now();
    return (
      cache.version === CACHE_VERSION &&
      now - cache.timestamp < CACHE_EXPIRE_TIME
    );
  }

  /**
   * 创建缓存数据
   */
  private createCacheData<T>(data: T): CacheData<T> {
    return {
      data,
      timestamp: Date.now(),
      version: CACHE_VERSION,
    };
  }

  /**
   * 获取缓存的播放记录
   */
  getCachedPlayRecords(owner?: string): Record<string, PlayRecord> | null {
    const username = owner || this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.playRecords;

    // A local checkpoint is durable, even when the network is unavailable.
    if (cached && cached.version === CACHE_VERSION) {
      return cached.data;
    }

    return null;
  }

  /**
   * 缓存播放记录
   */
  cachePlayRecords(data: Record<string, PlayRecord>, owner?: string): void {
    const username = owner || this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.playRecords = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 获取缓存的收藏
   */
  getCachedFavorites(owner?: string): Record<string, Favorite> | null {
    const username = owner || this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.favorites;

    if (cached && cached.version === CACHE_VERSION) {
      return cached.data;
    }

    return null;
  }

  /**
   * 缓存收藏
   */
  cacheFavorites(data: Record<string, Favorite>, owner?: string): void {
    const username = owner || this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.favorites = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 获取缓存的搜索历史
   */
  getCachedSearchHistory(): string[] | null {
    const username = this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.searchHistory;

    if (cached && this.isCacheValid(cached)) {
      return cached.data;
    }

    return null;
  }

  /**
   * 缓存搜索历史
   */
  cacheSearchHistory(data: string[]): void {
    const username = this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.searchHistory = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 清除指定用户的所有缓存
   */
  clearUserCache(username?: string): void {
    const targetUsername = username || this.getCurrentUsername();
    if (!targetUsername) return;

    try {
      const cacheKey = this.getUserCacheKey(targetUsername);
      localStorage.removeItem(cacheKey);
    } catch (error) {
      console.warn('清除用户缓存失败:', error);
    }
  }

  /**
   * 清除所有过期缓存
   */
  clearExpiredCaches(): void {
    if (typeof window === 'undefined') return;

    try {
      const keysToRemove: string[] = [];

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(CACHE_PREFIX)) {
          try {
            const cache = JSON.parse(localStorage.getItem(key) || '{}');
            // 检查是否有任何缓存数据过期
            let hasValidData = Boolean(
              cache.playRecords?.data &&
                Object.keys(cache.playRecords.data).length
            );
            for (const [, cacheData] of Object.entries(cache)) {
              if (cacheData && this.isCacheValid(cacheData as CacheData<any>)) {
                hasValidData = true;
                break;
              }
            }
            if (!hasValidData) {
              keysToRemove.push(key);
            }
          } catch {
            // 解析失败的缓存也删除
            keysToRemove.push(key);
          }
        }
      }

      keysToRemove.forEach((key) => localStorage.removeItem(key));
    } catch (error) {
      console.warn('清除过期缓存失败:', error);
    }
  }
}

// 获取缓存管理器实例
const cacheManager = HybridCacheManager.getInstance();

// ---- 错误处理辅助函数 ----
/**
 * 数据库操作失败时的通用错误处理
 * 立即从数据库刷新对应类型的缓存以保持数据一致性
 */
async function handleDatabaseOperationFailure(
  dataType: 'playRecords' | 'favorites' | 'searchHistory',
  error: any
): Promise<void> {
  console.error(`数据库操作失败 (${dataType}):`, error);

  try {
    let freshData: any;
    let eventName: string;

    switch (dataType) {
      case 'playRecords':
        freshData = await getPlayRecordSync().refresh();
        eventName = 'playRecordsUpdated';
        break;
      case 'favorites':
        freshData = await getFavoriteSync().refresh();
        eventName = 'favoritesUpdated';
        break;
      case 'searchHistory':
        freshData = await fetchFromApi<string[]>(`/api/searchhistory`);
        cacheManager.cacheSearchHistory(freshData);
        eventName = 'searchHistoryUpdated';
        break;
    }

    // 触发更新事件通知组件
    window.dispatchEvent(
      new CustomEvent(eventName, {
        detail: freshData,
      })
    );
  } catch (refreshErr) {
    console.error(`刷新${dataType}缓存失败:`, refreshErr);
  }
}

// 页面加载时清理过期缓存
if (typeof window !== 'undefined') {
  setTimeout(() => cacheManager.clearExpiredCaches(), 1000);
}

// ---- 工具函数 ----
async function fetchFromApi<T>(path: string): Promise<T> {
  const owner = getAuthInfoFromBrowserCookie()?.username;
  const { status, data } = await fetchRecordResponse(path);
  if (status < 200 || status >= 300)
    throw new Error(`请求 ${path} 失败: ${status}`);
  if (getAuthInfoFromBrowserCookie()?.username !== owner)
    throw new Error('登录状态已改变，请刷新页面');
  return data as T;
}

/**
 * 生成存储key
 */
export function generateStorageKey(source: string, id: string): string {
  return `${source}+${id}`;
}

const playRecordClients = new Map<string, PlayRecordSync>();

function publishPlayRecords(records: Record<string, PlayRecord>) {
  window.dispatchEvent(
    new CustomEvent('playRecordsUpdated', { detail: records })
  );
}

function readLocalPlayRecords(): Record<string, PlayRecord> {
  const raw = localStorage.getItem(PLAY_RECORDS_KEY);
  const value = raw ? JSON.parse(raw) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('本机观看记录无法读取，请重试');
  return value;
}

function getPlayRecordSync(): PlayRecordSync {
  const owner = getAuthInfoFromBrowserCookie()?.username;
  if (!owner) throw new Error('登录已失效，请重新登录');
  let client = playRecordClients.get(owner);
  if (!client) {
    client = new PlayRecordSync({
      read: () => cacheManager.getCachedPlayRecords(owner) || {},
      write: (records) => cacheManager.cachePlayRecords(records, owner),
      publish: publishPlayRecords,
      isCurrent: () => getAuthInfoFromBrowserCookie()?.username === owner,
    });
    playRecordClients.set(owner, client);
  }
  return client;
}

/** List views may render durable local checkpoints while a guarded refresh runs. */
export function getPlayRecordsSnapshot(): Record<string, PlayRecord> | null {
  if (typeof window === 'undefined') return null;
  if (STORAGE_TYPE === 'localstorage') return readLocalPlayRecords();
  return cacheManager.getCachedPlayRecords()
    ? getPlayRecordSync().records()
    : null;
}

export async function getAllPlayRecords({
  fresh = false,
  strict = false,
}: { fresh?: boolean; strict?: boolean } = {}): Promise<
  Record<string, PlayRecord>
> {
  if (typeof window === 'undefined') return {};
  try {
    if (STORAGE_TYPE === 'localstorage') return readLocalPlayRecords();
    const client = getPlayRecordSync();
    const cached = cacheManager.getCachedPlayRecords();
    if (cached && !fresh) {
      void client.refresh().catch(() => undefined);
      return client.records();
    }
    return await client.refresh().catch((error) => {
      if (strict) throw error;
      return client.records();
    });
  } catch (error) {
    if (strict) throw error;
    // Listing history must not prevent independent favorites/home content from rendering.
    return {};
  }
}

/** Playback must distinguish a confirmed empty record from an unavailable server. */
export async function loadPlayRecord(
  source: string,
  id: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<PlayRecordLoadResult> {
  if (typeof window === 'undefined' || signal?.aborted)
    return { status: 'error', message: '读取已取消' };
  const key = generateStorageKey(source, id);
  try {
    if (STORAGE_TYPE !== 'localstorage')
      return getPlayRecordSync().load(key, signal);
    const record = readLocalPlayRecords()[key];
    return record ? { status: 'found', record } : { status: 'empty' };
  } catch (error) {
    return {
      status: 'error',
      message:
        error instanceof Error ? error.message : '观看记录读取失败，请重试',
    };
  }
}

/** Resolves after the local checkpoint is saved and the latest snapshot is queued. */
export async function savePlayRecord(
  source: string,
  id: string,
  record: PlayRecord,
  options: { localOnly?: boolean } = {}
): Promise<void> {
  if (typeof window === 'undefined') return;
  const key = generateStorageKey(source, id);
  if (STORAGE_TYPE !== 'localstorage') {
    const client = getPlayRecordSync();
    client.save(
      key,
      preserveRecordPresentation(client.records()[key], record),
      options
    );
    return;
  }
  const before = readLocalPlayRecords();
  const records = {
    ...before,
    [key]: preserveRecordPresentation(before[key], record),
  };
  localStorage.setItem(PLAY_RECORDS_KEY, JSON.stringify(records));
  publishPlayRecords(records);
}

type RecordPresentation = Pick<
  PlayRecord,
  | 'completed'
  | 'completed_at'
  | 'completion_source'
  | 'completed_episodes'
  | 'hidden_from_continue'
>;
export type PlayRecordPresentationUndo = {
  key: string;
  owner: string;
  before: RecordPresentation;
  after: RecordPresentation;
};

const presentation = (record: PlayRecord): RecordPresentation => ({
  completed: record.completed === true,
  completed_at: record.completed_at,
  completion_source: record.completion_source,
  completed_episodes: record.completed_episodes,
  hidden_from_continue: record.hidden_from_continue === true,
});
const recordOwner = () =>
  STORAGE_TYPE === 'localstorage'
    ? 'localstorage'
    : getAuthInfoFromBrowserCookie()?.username || '';

async function presentationRecord(key: string): Promise<PlayRecord> {
  const result = await loadPlayRecord(...splitRecordKey(key));
  if (result.status !== 'found')
    throw new Error(
      result.status === 'error' || result.status === 'conflict'
        ? result.message
        : '这条观看记录已不存在，请刷新后重试'
    );
  return result.record;
}

/** Changes only presentation metadata; the existing revision CAS remains authoritative. */
export async function updatePlayRecordPresentation(
  key: string,
  change: { completed?: boolean; hidden_from_continue?: boolean }
): Promise<PlayRecordPresentationUndo> {
  const owner = recordOwner();
  const record = await presentationRecord(key);
  if (recordOwner() !== owner) throw new Error('登录状态已改变，请刷新页面');
  const next = preserveRecordPresentation(record, {
    ...record,
    ...change,
    ...(change.completed === true
      ? {
          completed_at: Date.now(),
          completion_source: 'manual' as const,
          completed_episodes: record.total_episodes,
        }
      : {}),
  });
  await savePlayRecord(...splitRecordKey(key), next);
  return {
    key,
    owner,
    before: presentation(record),
    after: presentation(next),
  };
}

/** Undo never restores an old playback position or overwrites a later status choice. */
export async function undoPlayRecordPresentation(
  change: PlayRecordPresentationUndo
): Promise<boolean> {
  if (recordOwner() !== change.owner)
    throw new Error('登录状态已改变，请刷新页面');
  const current = await presentationRecord(change.key);
  if (recordOwner() !== change.owner)
    throw new Error('登录状态已改变，请刷新页面');
  if (JSON.stringify(presentation(current)) !== JSON.stringify(change.after))
    return false;
  await savePlayRecord(...splitRecordKey(change.key), {
    ...current,
    ...change.before,
  });
  return true;
}

export function flushPlayRecordWrites(
  options: { keepalive?: boolean } = {}
): void {
  if (typeof window === 'undefined' || STORAGE_TYPE === 'localstorage') return;
  try {
    getPlayRecordSync().flush(options);
  } catch {
    /* No authenticated owner to sync. */
  }
}

export async function deletePlayRecord(
  source: string,
  id: string
): Promise<void> {
  if (typeof window === 'undefined') return;
  const key = generateStorageKey(source, id);
  if (STORAGE_TYPE === 'localstorage') {
    const records = readLocalPlayRecords();
    delete records[key];
    localStorage.setItem(PLAY_RECORDS_KEY, JSON.stringify(records));
    publishPlayRecords(records);
    return;
  }
  const owner = getAuthInfoFromBrowserCookie()?.username;
  const client = getPlayRecordSync();
  client.cancel(key);
  const records = cacheManager.getCachedPlayRecords(owner) || {};
  delete records[key];
  cacheManager.cachePlayRecords(records, owner);
  publishPlayRecords(client.records());
  const response = await fetchRecordResponse(
    `/api/playrecords?key=${encodeURIComponent(key)}`,
    { method: 'DELETE' }
  );
  if (response.status !== 200) {
    void client.refresh().catch(() => undefined);
    throw new Error('删除观看记录失败，请重试');
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    const owner = getAuthInfoFromBrowserCookie()?.username;
    if (
      STORAGE_TYPE === 'localstorage' &&
      (event.key === FAVORITES_KEY || event.key === null)
    ) {
      try {
        publishFavorites(readLocalFavorites());
      } catch {
        /* Invalid external value. */
      }
    }
    if (
      STORAGE_TYPE === 'localstorage' &&
      (event.key === PLAY_RECORDS_KEY || event.key === null)
    ) {
      try {
        publishPlayRecords(readLocalPlayRecords());
      } catch {
        /* Ignore malformed external storage. */
      }
    } else if (
      owner &&
      (event.key === `${CACHE_PREFIX}${owner}` || event.key === null)
    ) {
      try {
        publishPlayRecords(getPlayRecordSync().records());
        const favorites = getFavoriteSync();
        favorites.externalUpdate(cacheManager.getCachedFavorites(owner));
        publishFavorites(favorites.snapshot() || {});
      } catch {
        /* The account may have changed. */
      }
    }
  });
  window.addEventListener('online', () => flushPlayRecordWrites());
}

/* ---------------- 搜索历史相关 API ---------------- */

/**
 * 获取搜索历史。
 * D1 存储模式下使用混合缓存策略：优先返回缓存数据，后台异步同步最新数据。
 */
export async function getSearchHistory(): Promise<string[]> {
  // 服务器端渲染阶段直接返回空
  if (typeof window === 'undefined') {
    return [];
  }

  // D1 存储模式：使用混合缓存策略
  if (STORAGE_TYPE !== 'localstorage') {
    // 优先从缓存获取数据
    const cachedData = cacheManager.getCachedSearchHistory();

    if (cachedData) {
      // 返回缓存数据，同时后台异步更新
      fetchFromApi<string[]>(`/api/searchhistory`)
        .then((freshData) => {
          // 只有数据真正不同时才更新缓存
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cacheSearchHistory(freshData);
            // 触发数据更新事件
            window.dispatchEvent(
              new CustomEvent('searchHistoryUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          console.warn('后台同步搜索历史失败:', err);
        });

      return cachedData;
    } else {
      // 缓存为空，直接从 API 获取并缓存
      try {
        const freshData = await fetchFromApi<string[]>(`/api/searchhistory`);
        cacheManager.cacheSearchHistory(freshData);
        return freshData;
      } catch (err) {
        console.error('获取搜索历史失败:', err);
        return [];
      }
    }
  }

  // localStorage 模式
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as string[];
    // 仅返回字符串数组
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    console.error('读取搜索历史失败:', err);
    return [];
  }
}

/**
 * 将关键字添加到搜索历史。
 * D1 存储模式下使用乐观更新：先更新缓存，再异步同步到数据库。
 */
export async function addSearchHistory(keyword: string): Promise<void> {
  const trimmed = keyword.trim();
  if (!trimmed) return;

  // D1 存储模式：乐观更新策略
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新缓存
    const cachedHistory = cacheManager.getCachedSearchHistory() || [];
    const newHistory = [trimmed, ...cachedHistory.filter((k) => k !== trimmed)];
    // 限制长度
    if (newHistory.length > SEARCH_HISTORY_LIMIT) {
      newHistory.length = SEARCH_HISTORY_LIMIT;
    }
    cacheManager.cacheSearchHistory(newHistory);

    // 触发立即更新事件
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );

    // 异步同步到数据库
    try {
      const res = await fetch('/api/searchhistory', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ keyword: trimmed }),
      });
      if (!res.ok) throw new Error(`保存搜索历史失败: ${res.status}`);
    } catch (err) {
      await handleDatabaseOperationFailure('searchHistory', err);
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;

  try {
    const history = await getSearchHistory();
    const newHistory = [trimmed, ...history.filter((k) => k !== trimmed)];
    // 限制长度
    if (newHistory.length > SEARCH_HISTORY_LIMIT) {
      newHistory.length = SEARCH_HISTORY_LIMIT;
    }
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(newHistory));
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );
  } catch (err) {
    console.error('保存搜索历史失败:', err);
  }
}

/**
 * 清空搜索历史。
 * D1 存储模式下使用乐观更新：先更新缓存，再异步同步到数据库。
 */
export async function clearSearchHistory(): Promise<void> {
  // D1 存储模式：乐观更新策略
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新缓存
    cacheManager.cacheSearchHistory([]);

    // 触发立即更新事件
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: [],
      })
    );

    // 异步同步到数据库
    try {
      const res = await fetch(`/api/searchhistory`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(`清空搜索历史失败: ${res.status}`);
    } catch (err) {
      await handleDatabaseOperationFailure('searchHistory', err);
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;
  localStorage.removeItem(SEARCH_HISTORY_KEY);
  window.dispatchEvent(
    new CustomEvent('searchHistoryUpdated', {
      detail: [],
    })
  );
}

/**
 * 删除单条搜索历史。
 * D1 存储模式下使用乐观更新：先更新缓存，再异步同步到数据库。
 */
export async function deleteSearchHistory(keyword: string): Promise<void> {
  const trimmed = keyword.trim();
  if (!trimmed) return;

  // D1 存储模式：乐观更新策略
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新缓存
    const cachedHistory = cacheManager.getCachedSearchHistory() || [];
    const newHistory = cachedHistory.filter((k) => k !== trimmed);
    cacheManager.cacheSearchHistory(newHistory);

    // 触发立即更新事件
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );

    // 异步同步到数据库
    try {
      const res = await fetch(
        `/api/searchhistory?keyword=${encodeURIComponent(trimmed)}`,
        {
          method: 'DELETE',
        }
      );
      if (!res.ok) throw new Error(`删除搜索历史失败: ${res.status}`);
    } catch (err) {
      await handleDatabaseOperationFailure('searchHistory', err);
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;

  try {
    const history = await getSearchHistory();
    const newHistory = history.filter((k) => k !== trimmed);
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(newHistory));
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );
  } catch (err) {
    console.error('删除搜索历史失败:', err);
  }
}

// ---------------- 收藏相关 API ----------------

const favoriteClients = new Map<string, FavoriteSync>();

function publishFavorites(favorites: Record<string, Favorite>) {
  window.dispatchEvent(
    new CustomEvent('favoritesUpdated', { detail: favorites })
  );
}

function readLocalFavorites(): Record<string, Favorite> {
  const raw = localStorage.getItem(FAVORITES_KEY);
  const value = raw ? JSON.parse(raw) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('本机收藏记录无法读取，请重试');
  return value;
}

function getFavoriteSync(): FavoriteSync {
  const owner = getAuthInfoFromBrowserCookie()?.username;
  if (!owner) throw new Error('登录已失效，请重新登录');
  let client = favoriteClients.get(owner);
  if (!client) {
    client = new FavoriteSync({
      read: () => cacheManager.getCachedFavorites(owner),
      write: (value) => cacheManager.cacheFavorites(value, owner),
      publish: publishFavorites,
      isCurrent: () => getAuthInfoFromBrowserCookie()?.username === owner,
      fetch: () => fetchFromApi<Record<string, Favorite>>('/api/favorites'),
      mutate: async (key, favorite) => {
        const response = await fetchRecordResponse(
          key && !favorite
            ? `/api/favorites?key=${encodeURIComponent(key)}`
            : '/api/favorites',
          favorite
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ key, favorite }),
              }
            : { method: 'DELETE' }
        );
        if (response.status < 200 || response.status >= 300)
          throw new Error(
            response.status === 401
              ? '登录已失效，请重新登录'
              : '收藏操作未能保存，请重试'
          );
      },
    });
    favoriteClients.set(owner, client);
  }
  return client;
}

/** Existing favorites can render immediately, independently of history decoration. */
export function getFavoritesSnapshot(): Record<string, Favorite> | null {
  if (typeof window === 'undefined') return null;
  return STORAGE_TYPE === 'localstorage'
    ? readLocalFavorites()
    : getFavoriteSync().snapshot();
}

/** A fresh read rejects on failure; failure must never masquerade as an empty list. */
export async function getAllFavorites(
  options: { fresh?: boolean } = {}
): Promise<Record<string, Favorite>> {
  if (typeof window === 'undefined') return {};
  return STORAGE_TYPE === 'localstorage'
    ? readLocalFavorites()
    : getFavoriteSync().get(options);
}

export async function saveFavorite(
  source: string,
  id: string,
  favorite: Favorite
): Promise<void> {
  if (typeof window === 'undefined') return;
  const key = generateStorageKey(source, id);
  if (STORAGE_TYPE !== 'localstorage')
    return getFavoriteSync().mutate(key, favorite);
  const favorites = { ...readLocalFavorites(), [key]: favorite };
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  publishFavorites(favorites);
}

export async function deleteFavorite(
  source: string,
  id: string
): Promise<void> {
  if (typeof window === 'undefined') return;
  const key = generateStorageKey(source, id);
  if (STORAGE_TYPE !== 'localstorage')
    return getFavoriteSync().mutate(key, null);
  const favorites = { ...readLocalFavorites() };
  delete favorites[key];
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  publishFavorites(favorites);
}

export async function isFavorited(
  source: string,
  id: string
): Promise<boolean> {
  const favorites = await getAllFavorites();
  return Boolean(favorites[generateStorageKey(source, id)]);
}

/**
 * 清空全部播放记录
 * D1 存储模式下使用乐观更新：先更新缓存，再异步同步到数据库。
 */
export async function clearAllPlayRecords(): Promise<void> {
  // D1 存储模式：乐观更新策略
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新缓存
    cacheManager.cachePlayRecords({});

    // 触发立即更新事件
    window.dispatchEvent(
      new CustomEvent('playRecordsUpdated', {
        detail: {},
      })
    );

    // 异步同步到数据库
    try {
      const res = await fetch(`/api/playrecords`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw new Error(`清空播放记录失败: ${res.status}`);
    } catch (err) {
      await handleDatabaseOperationFailure('playRecords', err);
      throw err;
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;
  localStorage.removeItem(PLAY_RECORDS_KEY);
  window.dispatchEvent(
    new CustomEvent('playRecordsUpdated', {
      detail: {},
    })
  );
}

/** Clear is serialized with single-item mutations and rolls back on failure. */
export async function clearAllFavorites(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (STORAGE_TYPE !== 'localstorage')
    return getFavoriteSync().mutate(null, null);
  localStorage.removeItem(FAVORITES_KEY);
  publishFavorites({});
}

// ---------------- 混合缓存辅助函数 ----------------

/**
 * 清除当前用户的所有缓存数据
 * 用于用户登出时清理缓存
 */
export function clearUserCache(): void {
  favoriteClients.clear();
  if (STORAGE_TYPE !== 'localstorage') {
    cacheManager.clearUserCache();
  }
}

/**
 * 手动刷新所有缓存数据
 * 强制从服务器重新获取数据并更新缓存
 */
export async function refreshAllCache(): Promise<void> {
  if (STORAGE_TYPE !== 'd1') return;

  try {
    // 并行刷新所有数据
    const [playRecords, favorites, searchHistory] = await Promise.allSettled([
      getPlayRecordSync().refresh(),
      getFavoriteSync().refresh(),
      fetchFromApi<string[]>(`/api/searchhistory`),
    ]);

    // Both clients commit and publish only guarded snapshots themselves.
    void playRecords;
    void favorites;

    if (searchHistory.status === 'fulfilled') {
      cacheManager.cacheSearchHistory(searchHistory.value);
      window.dispatchEvent(
        new CustomEvent('searchHistoryUpdated', {
          detail: searchHistory.value,
        })
      );
    }
  } catch (err) {
    console.error('刷新缓存失败:', err);
  }
}

/**
 * 获取缓存状态信息
 * 用于调试和监控缓存健康状态
 */
export function getCacheStatus(): {
  hasPlayRecords: boolean;
  hasFavorites: boolean;
  hasSearchHistory: boolean;
  username: string | null;
} {
  if (STORAGE_TYPE !== 'd1') {
    return {
      hasPlayRecords: false,
      hasFavorites: false,
      hasSearchHistory: false,
      username: null,
    };
  }

  const authInfo = getAuthInfoFromBrowserCookie();
  return {
    hasPlayRecords: !!cacheManager.getCachedPlayRecords(),
    hasFavorites: !!cacheManager.getCachedFavorites(),
    hasSearchHistory: !!cacheManager.getCachedSearchHistory(),
    username: authInfo?.username || null,
  };
}

// ---------------- React Hook 辅助类型 ----------------

export type CacheUpdateEvent =
  | 'playRecordsUpdated'
  | 'favoritesUpdated'
  | 'searchHistoryUpdated';

/**
 * 用于 React 组件监听数据更新的事件监听器
 * 使用方法：
 *
 * useEffect(() => {
 *   const unsubscribe = subscribeToDataUpdates('playRecordsUpdated', (data) => {
 *     setPlayRecords(data);
 *   });
 *   return unsubscribe;
 * }, []);
 */
export function subscribeToDataUpdates<T>(
  eventType: CacheUpdateEvent,
  callback: (data: T) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  const handleUpdate = (event: CustomEvent) => {
    callback(event.detail);
  };

  window.addEventListener(eventType, handleUpdate as EventListener);

  return () => {
    window.removeEventListener(eventType, handleUpdate as EventListener);
  };
}

/**
 * 预加载所有用户数据到缓存
 * 适合在应用启动时调用，提升后续访问速度
 */
export async function preloadUserData(): Promise<void> {
  if (STORAGE_TYPE !== 'd1') return;

  // 检查是否已有有效缓存，避免重复请求
  const status = getCacheStatus();
  if (status.hasPlayRecords && status.hasFavorites && status.hasSearchHistory) {
    return;
  }

  // 后台静默预加载，不阻塞界面
  refreshAllCache().catch((err) => {
    console.warn('预加载用户数据失败:', err);
  });
}
