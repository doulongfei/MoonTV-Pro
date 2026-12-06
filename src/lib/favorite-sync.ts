import type { Favorite } from './types';

type Favorites = Record<string, Favorite>;
type Options = {
  read: () => Favorites | null;
  write: (value: Favorites) => void;
  publish: (value: Favorites) => void;
  isCurrent: () => boolean;
  fetch: () => Promise<Favorites>;
  mutate: (key: string | null, value: Favorite | null) => Promise<void>;
};
type Mutation = {
  key: string | null;
  value: Favorite | null;
  suppressed?: boolean;
};
const clone = (value: Favorites): Favorites =>
  Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, { ...item }])
  );
function apply(value: Favorites, mutation: Mutation): Favorites {
  if (mutation.suppressed) return value;
  if (mutation.key === null) return {};
  const next = { ...value };
  if (mutation.value) next[mutation.key] = { ...mutation.value };
  else delete next[mutation.key];
  return next;
}

/** One account shares reads; pending user actions are replayed over a confirmed base. */
export class FavoriteSync {
  private base: Favorites | null = null;
  private memory: Favorites | null = null;
  private version = 0;
  private pending = new Map<number, Mutation>();
  private request: Promise<Favorites> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private lastRefreshAt = 0;

  constructor(private options: Options) {}

  snapshot(): Favorites | null {
    if (this.memory === null) {
      const initial = this.options.read();
      this.base = initial === null ? null : clone(initial);
      this.memory = initial === null ? null : clone(initial);
    }
    return this.memory === null ? null : clone(this.memory);
  }

  private publish() {
    let value = clone(this.base || {});
    this.pending.forEach((mutation) => {
      value = apply(value, mutation);
    });
    this.memory = value;
    this.options.write(clone(value));
    if (this.options.isCurrent()) this.options.publish(clone(value));
  }

  externalUpdate(value: Favorites | null) {
    const before = this.snapshot() || {};
    ++this.version;
    const base = clone(this.base || {});
    const changed = new Set<string>();
    new Set([...Object.keys(before), ...Object.keys(value || {})]).forEach(
      (key) => {
        if (JSON.stringify(before[key]) === JSON.stringify(value?.[key]))
          return;
        changed.add(key);
        if (value?.[key]) base[key] = { ...value[key] };
        else delete base[key];
      }
    );
    this.pending.forEach((mutation) => {
      if (value === null || mutation.key === null || changed.has(mutation.key))
        mutation.suppressed = true;
    });
    this.base = value === null ? null : base;
    this.memory = value === null ? null : clone(value);
    this.lastRefreshAt = 0;
  }

  async get({ fresh = false }: { fresh?: boolean } = {}): Promise<Favorites> {
    if (!this.options.isCurrent())
      throw new Error('登录状态已改变，请刷新页面');
    const cached = this.snapshot();
    if (cached !== null && !fresh) {
      if (Date.now() - this.lastRefreshAt >= 30000)
        void this.refresh().catch(() => undefined);
      return cached;
    }
    return this.refresh();
  }

  refresh(): Promise<Favorites> {
    if (this.request) return this.request;
    const request: Promise<Favorites> = (async () => {
      await this.writes;
      if (!this.options.isCurrent())
        throw new Error('登录状态已改变，请刷新页面');
      const version = this.version;
      const incoming = await this.options.fetch();
      if (!this.options.isCurrent())
        throw new Error('登录状态已改变，请刷新页面');
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming))
        throw new Error('收藏列表响应无效，请重试');
      // A mutation may have been queued in the continuation of the awaited write.
      if (version === this.version && this.pending.size === 0) {
        this.base = clone(incoming);
        this.publish();
        this.lastRefreshAt = Date.now();
      }
      return this.snapshot() || {};
    })().finally(() => {
      if (this.request === request) this.request = null;
    });
    this.request = request;
    return request;
  }

  mutate(key: string | null, value: Favorite | null): Promise<void> {
    if (!this.options.isCurrent())
      return Promise.reject(new Error('登录状态已改变，请刷新页面'));
    this.snapshot();
    const version = ++this.version;
    const mutation: Mutation = { key, value };
    this.pending.set(version, mutation);
    try {
      this.publish();
    } catch (error) {
      this.pending.delete(version);
      return Promise.reject(error);
    }
    const operation = this.writes.then(async () => {
      try {
        if (!this.options.isCurrent())
          throw new Error('登录状态已改变，请刷新页面');
        await this.options.mutate(key, value);
        if (!this.options.isCurrent())
          throw new Error('登录状态已改变，请刷新页面');
        this.base = apply(clone(this.base || {}), mutation);
        this.lastRefreshAt = Date.now();
      } catch (error) {
        this.lastRefreshAt = 0;
        throw error;
      } finally {
        this.pending.delete(version);
        ++this.version;
        // Replaying later actions also handles clear-after-delete correctly: an
        // older rollback cannot resurrect a card hidden by a later clear.
        if (this.options.isCurrent()) this.publish();
      }
    });
    this.writes = operation.catch(() => undefined);
    return operation;
  }
}
