/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion */

import { Redis } from '@upstash/redis';

import { AdminConfig } from './admin.types';
import {
  AccountConflictError,
  DOCUMENT_CAS_SCRIPT,
  documentStorageKey,
  parseStoredDocument,
} from './atomic-document';
import { PLAY_RECORD_CAS_SCRIPT, publicPlayRecord } from './play-record-cas';
import { awaitWithSignal, throwIfAborted } from './request-control';
import {
  AdminAccountChange,
  DocumentWriteResult,
  Favorite,
  IStorage,
  PlayRecord,
  PlayRecordWriteCondition,
  PlayRecordWriteResult,
  StoredDocument,
} from './types';
import {
  assertValidUsername,
  escapeRedisGlob,
  userNamespace,
} from './username';

// 搜索历史最大条数
const SEARCH_HISTORY_LIMIT = 20;

export class RedisStorage implements IStorage {
  private client: Redis;

  constructor() {
    this.client = Redis.fromEnv();
  }

  async readDocument<T>(name: string): Promise<StoredDocument<T> | null> {
    return parseStoredDocument<T>(
      await this.client.get(documentStorageKey(name))
    );
  }

  async compareAndSetDocument<T>(
    name: string,
    expectedRevision: number | null,
    next: T
  ): Promise<DocumentWriteResult<T>> {
    if (
      expectedRevision !== null &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    ) {
      throw new Error('Invalid expected document revision');
    }
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      throw new Error('Invalid next document');
    }
    const result = await this.client.eval<[number, string], [number, unknown]>(
      DOCUMENT_CAS_SCRIPT,
      [documentStorageKey(name)],
      [
        expectedRevision ?? -1,
        JSON.stringify({
          ...next,
          schemaRevision: (expectedRevision ?? 0) + 1,
        }),
      ]
    );
    return {
      applied: Number(result[0]) === 1,
      document: parseStoredDocument<T>(result[1]),
    };
  }

  /** Credentials and the permission document commit together, after the revision check. */
  async compareAndSetAdminAccount(
    expectedRevision: number,
    config: AdminConfig,
    account: AdminAccountChange,
    signal?: AbortSignal
  ): Promise<DocumentWriteResult<AdminConfig>> {
    assertValidUsername(account.username);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new Error('Invalid expected document revision');
    const namespace = userNamespace(account.username);
    const keys = ['admin:config', this.userPwdKey(account.username)];
    if (account.action === 'delete') {
      const ownedKeys = await awaitWithSignal(
        this.client.keys(`${escapeRedisGlob(namespace)}:*`),
        signal
      );
      keys.push(
        ...ownedKeys.filter(
          (key) => key.startsWith(`${namespace}:`) && key !== keys[1]
        )
      );
    }
    throwIfAborted(signal);
    const result = await this.client.eval<
      [number, string, string, string],
      [number, unknown, ('exists' | 'missing')?]
    >(DOCUMENT_CAS_SCRIPT, keys, [
      expectedRevision,
      JSON.stringify({ ...config, schemaRevision: expectedRevision + 1 }),
      account.action,
      account.password || '',
    ]);
    if (result[2]) throw new AccountConflictError(result[2]);
    return {
      applied: Number(result[0]) === 1,
      document: parseStoredDocument<AdminConfig>(result[1]),
    };
  }

  // ---------- 播放记录 ----------
  private prKey(user: string, key: string) {
    return `${userNamespace(user)}:pr:${key}`;
  }

  async getPlayRecord(
    userName: string,
    key: string
  ): Promise<PlayRecord | null> {
    const val = await this.client.get<PlayRecord>(this.prKey(userName, key));
    // Upstash Redis automatically parses JSON if it was stored as JSON,
    // but here we might need to handle it carefully.
    // If we store with JSON.stringify, we might get a string back or an object depending on how it's saved.
    // Let's assume consistent behavior: we store strings or objects.
    // The previous implementation used JSON.stringify.
    // Upstash client can handle objects directly.
    return publicPlayRecord(val);
  }

  async setPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void> {
    const result = await this.compareAndSetPlayRecord(userName, key, record, {
      expectedRevision: record.revision || 0,
    });
    if (!result.applied)
      throw new Error('播放记录已被更新，请读取最新记录后重试');
  }

  async compareAndSetPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord,
    condition: PlayRecordWriteCondition
  ): Promise<PlayRecordWriteResult> {
    const result = await this.client.eval<
      [string, number, string, number],
      [number, unknown, ('superseded' | 'revision')?]
    >(
      PLAY_RECORD_CAS_SCRIPT,
      [this.prKey(userName, key)],
      [
        JSON.stringify(publicPlayRecord(record)),
        condition.expectedRevision,
        condition.writerId || '',
        condition.sequence || 0,
      ]
    );
    return {
      applied: Number(result[0]) === 1,
      record: publicPlayRecord(result[1]),
      ...(result[2] ? { conflict: result[2] } : {}),
    };
  }

  async getAllPlayRecords(
    userName: string
  ): Promise<Record<string, PlayRecord>> {
    const prefix = `${userNamespace(userName)}:pr:`;
    const pattern = `${escapeRedisGlob(prefix)}*`;
    const keys = await this.client.keys(pattern);
    if (keys.length === 0) return {};

    // mget in upstash returns array of values
    const values = await this.client.mget<PlayRecord[]>(...keys);

    const result: Record<string, PlayRecord> = {};
    keys.forEach((fullKey: string, idx: number) => {
      const rec = publicPlayRecord(values[idx]);
      if (rec && fullKey.startsWith(prefix)) {
        // 截取 source+id 部分
        const keyPart = fullKey.slice(prefix.length);
        result[keyPart] = rec;
      }
    });
    return result;
  }

  async deletePlayRecord(userName: string, key: string): Promise<void> {
    await this.client.del(this.prKey(userName, key));
  }

  // ---------- 收藏 ----------
  private favKey(user: string, key: string) {
    return `${userNamespace(user)}:fav:${key}`;
  }

  async getFavorite(userName: string, key: string): Promise<Favorite | null> {
    const val = await this.client.get<Favorite>(this.favKey(userName, key));
    return val || null;
  }

  async setFavorite(
    userName: string,
    key: string,
    favorite: Favorite
  ): Promise<void> {
    await this.client.set(this.favKey(userName, key), favorite);
  }

  /** Maintenance can update metadata only while the user's exact favorite still exists. */
  async compareAndSetFavorite(
    userName: string,
    key: string,
    expected: Favorite,
    next: Favorite
  ): Promise<boolean> {
    const result = await this.client.eval<[string, string], number>(
      "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET', KEYS[1], ARGV[2]) return 1",
      [this.favKey(userName, key)],
      [JSON.stringify(expected), JSON.stringify(next)]
    );
    return Number(result) === 1;
  }

  async getAllFavorites(userName: string): Promise<Record<string, Favorite>> {
    const prefix = `${userNamespace(userName)}:fav:`;
    const pattern = `${escapeRedisGlob(prefix)}*`;
    const keys = await this.client.keys(pattern);
    if (keys.length === 0) return {};

    const values = await this.client.mget<Favorite[]>(...keys);

    const result: Record<string, Favorite> = {};
    keys.forEach((fullKey: string, idx: number) => {
      const fav = values[idx];
      if (fav && fullKey.startsWith(prefix)) {
        const keyPart = fullKey.slice(prefix.length);
        result[keyPart] = fav;
      }
    });
    return result;
  }

  async deleteFavorite(userName: string, key: string): Promise<void> {
    await this.client.del(this.favKey(userName, key));
  }

  // ---------- 用户注册 / 登录 ----------
  private userPwdKey(user: string) {
    return `${userNamespace(user)}:pwd`;
  }

  async registerUser(userName: string, password: string): Promise<void> {
    assertValidUsername(userName);
    const created = await this.client.set(this.userPwdKey(userName), password, {
      nx: true,
    });
    if (created !== 'OK') throw new AccountConflictError('exists');
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    const stored = await this.client.get<string>(this.userPwdKey(userName));
    if (stored === null) return false;
    return stored === password;
  }

  // 检查用户是否存在
  async checkUserExist(userName: string): Promise<boolean> {
    const exists = await this.client.exists(this.userPwdKey(userName));
    return exists === 1;
  }

  // 修改用户密码
  async changePassword(userName: string, newPassword: string): Promise<void> {
    await this.client.set(this.userPwdKey(userName), newPassword);
  }

  // 删除用户及其所有数据
  async deleteUser(userName: string): Promise<void> {
    // 删除用户密码
    await this.client.del(this.userPwdKey(userName));

    // 删除搜索历史
    await this.client.del(this.shKey(userName));

    // 删除播放记录
    const playRecordPattern = `${escapeRedisGlob(
      userNamespace(userName)
    )}:pr:*`;
    const playRecordKeys = await this.client.keys(playRecordPattern);
    if (playRecordKeys.length > 0) {
      await this.client.del(...playRecordKeys);
    }

    // 删除收藏夹
    const favoritePattern = `${escapeRedisGlob(userNamespace(userName))}:fav:*`;
    const favoriteKeys = await this.client.keys(favoritePattern);
    if (favoriteKeys.length > 0) {
      await this.client.del(...favoriteKeys);
    }
  }

  // ---------- 搜索历史 ----------
  private shKey(user: string) {
    return `${userNamespace(user)}:sh`;
  }

  async getSearchHistory(userName: string): Promise<string[]> {
    return (await this.client.lrange(this.shKey(userName), 0, -1)) || [];
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    const key = this.shKey(userName);
    // 先去重
    await this.client.lrem(key, 0, keyword);
    // 插入到最前
    await this.client.lpush(key, keyword);
    // 限制最大长度
    await this.client.ltrim(key, 0, SEARCH_HISTORY_LIMIT - 1);
  }

  async deleteSearchHistory(userName: string, keyword?: string): Promise<void> {
    const key = this.shKey(userName);
    if (keyword) {
      await this.client.lrem(key, 0, keyword);
    } else {
      await this.client.del(key);
    }
  }

  // ---------- 获取全部用户 ----------
  async getAllUsers(): Promise<string[]> {
    const keys = await this.client.keys('u:*:pwd');
    return keys
      .map((k) => {
        const match = k.match(/^u:(.+?):pwd$/);
        return match ? match[1] : undefined;
      })
      .filter((u): u is string => typeof u === 'string');
  }

  // ---------- 管理员配置 ----------
  async getAdminConfig(): Promise<AdminConfig | null> {
    return this.readDocument<AdminConfig>('admin-config');
  }

  async setAdminConfig(config: AdminConfig): Promise<void> {
    const result = await this.compareAndSetDocument(
      'admin-config',
      config.schemaRevision ?? 0,
      config
    );
    if (!result.applied) throw new Error('管理员配置已更新，请重新读取后重试');
  }
}
