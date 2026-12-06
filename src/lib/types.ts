import { AdminConfig } from './admin.types';

// 播放记录数据结构
export interface PlayRecord {
  title: string;
  source_name: string;
  cover: string;
  year: string;
  index: number; // 第几集
  total_episodes: number; // 总集数
  play_time: number; // 播放进度（秒）
  total_time: number; // 总进度（秒）
  save_time: number; // 记录保存时间（时间戳）
  search_title: string; // 搜索时使用的标题
  /** Labels/identity describe an episode, never a signed playback URL. */
  episode_title?: string;
  episode_key?: string;
  episode_identity_version?: 1;
  play_source?: string;
  /** Stable upstream playback-group identity; never a media URL. */
  play_group_id?: string;
  /** Assigned atomically by storage; missing on legacy records means revision zero. */
  revision?: number;
  /** Explicit final-episode ended or a manual action; index alone never means completion. */
  completed?: boolean;
  completed_at?: number;
  completion_source?: 'ended' | 'manual';
  completed_episodes?: number;
  /** Hiding a continue-watching card leaves every source's resume record intact. */
  hidden_from_continue?: boolean;
  douban_id?: number;
}

export interface PlayRecordWriteCondition {
  expectedRevision: number;
  writerId?: string;
  sequence?: number;
}

export interface PlayRecordWriteResult {
  applied: boolean;
  record: PlayRecord | null;
  conflict?: 'superseded' | 'revision';
}

// 收藏数据结构
export interface Favorite {
  source_name: string;
  total_episodes: number; // 总集数
  title: string;
  year: string;
  cover: string;
  save_time: number; // 记录保存时间（时间戳）
  search_title?: string; // 搜索时使用的标题
}

/** Each document has its own atomic revision and storage key. */
export type StoredDocument<T> = T & { schemaRevision: number };

export interface DocumentWriteResult<T> {
  applied: boolean;
  document: StoredDocument<T> | null;
}

export interface AdminAccountChange {
  action: 'create' | 'password' | 'delete';
  username: string;
  password?: string;
}

// 存储接口
export interface IStorage {
  readDocument<T>(name: string): Promise<StoredDocument<T> | null>;
  /** null only creates an absent document; numeric revisions replace exactly that version. */
  compareAndSetDocument<T>(
    name: string,
    expectedRevision: number | null,
    next: T
  ): Promise<DocumentWriteResult<T>>;
  compareAndSetAdminAccount(
    expectedRevision: number,
    config: AdminConfig,
    account: AdminAccountChange,
    signal?: AbortSignal
  ): Promise<DocumentWriteResult<AdminConfig>>;
  // 播放记录相关
  getPlayRecord(userName: string, key: string): Promise<PlayRecord | null>;
  setPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void>;
  compareAndSetPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord,
    condition: PlayRecordWriteCondition
  ): Promise<PlayRecordWriteResult>;
  getAllPlayRecords(userName: string): Promise<{ [key: string]: PlayRecord }>;
  deletePlayRecord(userName: string, key: string): Promise<void>;

  // 收藏相关
  getFavorite(userName: string, key: string): Promise<Favorite | null>;
  setFavorite(userName: string, key: string, favorite: Favorite): Promise<void>;
  compareAndSetFavorite(
    userName: string,
    key: string,
    expected: Favorite,
    next: Favorite
  ): Promise<boolean>;
  getAllFavorites(userName: string): Promise<{ [key: string]: Favorite }>;
  deleteFavorite(userName: string, key: string): Promise<void>;

  // 用户相关
  registerUser(userName: string, password: string): Promise<void>;
  verifyUser(userName: string, password: string): Promise<boolean>;
  // 检查用户是否存在（无需密码）
  checkUserExist(userName: string): Promise<boolean>;
  // 修改用户密码
  changePassword(userName: string, newPassword: string): Promise<void>;
  // 删除用户（包括密码、搜索历史、播放记录、收藏夹）
  deleteUser(userName: string): Promise<void>;

  // 搜索历史相关
  getSearchHistory(userName: string): Promise<string[]>;
  addSearchHistory(userName: string, keyword: string): Promise<void>;
  deleteSearchHistory(userName: string, keyword?: string): Promise<void>;

  // 用户列表
  getAllUsers(): Promise<string[]>;

  // 管理员配置相关
  getAdminConfig(): Promise<AdminConfig | null>;
  setAdminConfig(config: AdminConfig): Promise<void>;
}

/** One upstream playback group. Its episodes never share indices with another group. */
export interface PlayGroup {
  id: string;
  name: string;
  episodes: string[];
  episode_titles: string[];
  /** Named groups remain stable across ordering, episode updates and signed URLs. */
  identity: 'named' | 'single' | 'fingerprint';
  format: 'hls' | 'file' | 'unknown';
}

// 搜索结果数据结构
export interface SearchResult {
  id: string;
  title: string;
  poster: string;
  episodes: string[];
  /** Source-provided labels aligned with episodes; missing/empty labels are unknown. */
  episode_titles?: string[];
  /** Name of the selected upstream playback group, when provided. */
  play_source?: string;
  /** Stable identity of the selected group; legacy projections remain compatible. */
  play_group_id?: string;
  play_groups?: PlayGroup[];
  /** Management intent, independent from a particular media sample's health. */
  source_state?: 'active' | 'paused' | 'archived';
  source: string;
  source_name: string;
  class?: string;
  year: string;
  desc?: string;
  type_name?: string;
  douban_id?: number;
}

// 豆瓣数据结构
export interface DoubanItem {
  id: string;
  title: string;
  poster: string;
  rate: string;
  year: string;
}

export interface DoubanResult {
  code: number;
  message: string;
  list: DoubanItem[];
}
