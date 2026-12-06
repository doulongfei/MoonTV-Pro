import type { PlayRecord } from './types';

interface LocalWrite {
  writer: string;
  sequence: number;
  expectedRevision: number;
  state: 'pending' | 'failed' | 'conflict' | 'synced' | 'unconfirmed';
  /** A conflicting server snapshot is kept separate from the original local version. */
  remoteRecord?: PlayRecord | null;
}

export type CachedPlayRecord = PlayRecord & { __local?: LocalWrite };
export type CachedPlayRecords = Record<string, CachedPlayRecord>;

// Leave headroom below the browser's shared 64 KiB keepalive quota.
const KEEPALIVE_LIMIT = 48 * 1024;
let keepaliveBytes = 0;
const keepaliveRequests = new Set<string>();

interface SyncOptions {
  read: () => CachedPlayRecords;
  write: (records: CachedPlayRecords) => void;
  publish: (records: Record<string, PlayRecord>) => void;
  isCurrent: () => boolean;
  fetcher?: typeof fetch;
  writerId?: string;
  timeoutMs?: number;
}

export type PlayRecordLoadResult =
  | { status: 'found'; record: PlayRecord }
  | { status: 'empty' }
  | {
      status: 'conflict';
      record: PlayRecord | null;
      localRecord: PlayRecord;
      message: string;
    }
  | { status: 'error'; message: string };

function publicRecord(record: CachedPlayRecord): PlayRecord {
  const { __local: _local, ...value } = record;
  void _local;
  return value;
}

function revision(record?: PlayRecord | null) {
  return Number.isSafeInteger(record?.revision) && Number(record?.revision) > 0
    ? Number(record?.revision)
    : 0;
}

function stamp(record?: CachedPlayRecord) {
  return record
    ? `${record.__local?.writer || ''}:${
        record.__local?.sequence || 0
      }:${revision(record)}`
    : '';
}

/** The timeout includes body parsing and still settles if a fetch implementation ignores abort. */
export async function fetchRecordResponse(
  path: string,
  init: RequestInit = {},
  timeoutMs = 8000,
  fetcher: typeof fetch = fetch
): Promise<{ status: number; data: unknown }> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  init.signal?.addEventListener('abort', abort, { once: true });
  if (init.signal?.aborted) abort();
  let rejectAbort: (() => void) | undefined;
  const timer = setTimeout(abort, timeoutMs);
  try {
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () =>
        reject(
          new Error(
            init.signal?.aborted ? '读取已取消' : '观看记录请求超时，请重试'
          )
        );
      controller.signal.addEventListener('abort', rejectAbort, { once: true });
      if (controller.signal.aborted) rejectAbort();
    });
    return await Promise.race([
      (async () => {
        if (controller.signal.aborted) throw new Error('读取已取消');
        const response = await fetcher(path, {
          ...init,
          signal: controller.signal,
          cache: 'no-store',
        });
        const data: unknown = await response.json();
        return { status: response.status, data };
      })(),
      aborted,
    ]);
  } finally {
    clearTimeout(timer);
    if (rejectAbort)
      controller.signal.removeEventListener('abort', rejectAbort);
    init.signal?.removeEventListener('abort', abort);
  }
}

/** One account's local checkpoints and bounded, coalesced server writes. */
export class PlayRecordSync {
  private readonly writer: string;
  private sequence = 0;
  private queue = new Map<string, CachedPlayRecord>();
  private active = new Map<
    string,
    { controller: AbortController; record: CachedPlayRecord }
  >();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private options: SyncOptions) {
    this.writer =
      options.writerId ||
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, 100);
  }

  records(): Record<string, PlayRecord> {
    return Object.fromEntries(
      Object.entries(this.options.read()).map(([key, record]) => [
        key,
        publicRecord(record),
      ])
    );
  }

  private publish() {
    if (this.options.isCurrent()) this.options.publish(this.records());
  }

  save(
    key: string,
    record: PlayRecord,
    { localOnly = false }: { localOnly?: boolean } = {}
  ) {
    if (!this.options.isCurrent()) return;
    const records = this.options.read();
    // An explicit revision is the user's confirmed conflict choice, including a
    // confirmed remote deletion (revision zero). Never infer that choice from a GET.
    const prior = records[key];
    const continuesOwnWrite =
      prior?.__local?.writer === this.writer &&
      prior.__local.state !== 'conflict' &&
      prior.__local.expectedRevision >= revision(record);
    const expectedRevision =
      record.revision !== undefined
        ? continuesOwnWrite
          ? Math.max(revision(prior), revision(record))
          : revision(record)
        : revision(prior);
    const next: CachedPlayRecord = {
      ...record,
      revision: expectedRevision,
      __local: {
        writer: this.writer,
        sequence: ++this.sequence,
        expectedRevision,
        state: localOnly ? 'unconfirmed' : 'pending',
      },
    };
    // Local persistence is synchronous and independent of every network promise.
    this.options.write({ ...records, [key]: next });
    this.publish();
    if (localOnly) {
      this.cancel(key);
      return;
    }
    this.queue.set(key, next);
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.pump();
      }, 100);
  }

  async load(key: string, signal?: AbortSignal): Promise<PlayRecordLoadResult> {
    try {
      await this.refresh(key, signal);
      const record = this.options.read()[key];
      if (record?.__local?.state === 'conflict') {
        return {
          status: 'conflict',
          record: record.__local.remoteRecord || null,
          localRecord: publicRecord(record),
          message:
            '服务器记录与本机未同步位置不同，请选择要继续的位置。尚未覆盖任何记录。',
        };
      }
      return record
        ? { status: 'found', record: publicRecord(record) }
        : { status: 'empty' };
    } catch (error) {
      return {
        status: 'error',
        message:
          error instanceof Error ? error.message : '观看记录读取失败，请重试',
      };
    }
  }

  async refresh(
    key?: string,
    signal?: AbortSignal
  ): Promise<Record<string, PlayRecord>> {
    if (!this.options.isCurrent())
      throw new Error('登录状态已改变，请刷新页面');
    const before = this.options.read();
    const response = await fetchRecordResponse(
      key
        ? `/api/playrecords?key=${encodeURIComponent(key)}`
        : '/api/playrecords',
      { signal },
      this.options.timeoutMs,
      this.options.fetcher
    );
    if (response.status !== 200)
      throw new Error(
        response.status === 401
          ? '登录已失效，请重新登录'
          : '观看记录读取失败，请重试'
      );
    if (!this.options.isCurrent())
      throw new Error('登录状态已改变，请刷新页面');
    const data = response.data as Record<string, PlayRecord> & {
      record?: PlayRecord | null;
    };
    if (
      !data ||
      typeof data !== 'object' ||
      (key && !Object.prototype.hasOwnProperty.call(data, 'record'))
    ) {
      throw new Error('观看记录响应无效，请重试');
    }
    const incoming: Record<string, PlayRecord> = key
      ? data.record
        ? { [key]: data.record }
        : {}
      : data;
    const current = this.options.read();
    const next = { ...current };
    const keys = key
      ? [key]
      : Array.from(
          new Set([...Object.keys(current), ...Object.keys(incoming)])
        );
    for (const item of keys) {
      const local = current[item];
      const remote = incoming[item];
      const dirty = local?.__local && local.__local.state !== 'synced';
      const changed = stamp(local) !== stamp(before[item]);
      if (dirty && local.__local) {
        const newerRemote =
          remote && revision(remote) > local.__local.expectedRevision;
        const deletedRemote =
          !remote && local.__local.expectedRevision > 0 && !changed;
        if (
          newerRemote ||
          deletedRemote ||
          local.__local.state === 'conflict'
        ) {
          next[item] = {
            ...local,
            __local: {
              ...local.__local,
              state: 'conflict',
              remoteRecord: remote || null,
            },
          };
          this.cancel(item);
        }
        continue;
      }
      // An old GET must not overwrite any mutation after it started, including deletion.
      if (changed || (remote && revision(local) > revision(remote))) {
        continue;
      }
      if (remote) next[item] = { ...remote };
      else delete next[item];
    }
    this.options.write(next);
    this.publish();
    return this.records();
  }

  /** Use after saving a pagehide/visibility checkpoint; duplicate sends are idempotent. */
  flush({ keepalive = false }: { keepalive?: boolean } = {}) {
    if (!this.options.isCurrent()) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const [key, record] of Object.entries(this.options.read())) {
      if (
        record.__local &&
        (record.__local.state === 'pending' ||
          record.__local.state === 'failed')
      ) {
        this.queue.set(key, record);
      }
    }
    if (keepalive) {
      for (const [key, record] of Array.from(this.queue)) {
        const token = `${record.__local?.writer}:${record.__local?.sequence}:${key}`;
        if (keepaliveRequests.has(token)) {
          this.queue.delete(key);
          continue;
        }
        const body = this.serialize(key, record);
        const bytes =
          typeof TextEncoder !== 'undefined'
            ? new TextEncoder().encode(body).byteLength
            : body.length * 3;
        if (keepaliveBytes + bytes > KEEPALIVE_LIMIT) continue;
        this.queue.delete(key);
        keepaliveBytes += bytes;
        keepaliveRequests.add(token);
        void this.send(key, record, true).finally(() => {
          keepaliveBytes -= bytes;
          keepaliveRequests.delete(token);
        });
      }
      return;
    }
    this.pump();
  }

  cancel(key: string) {
    this.queue.delete(key);
    this.active.get(key)?.controller.abort();
    this.active.delete(key);
  }

  private pump() {
    if (!this.options.isCurrent()) {
      this.queue.clear();
      return;
    }
    for (const [key, record] of Array.from(this.queue)) {
      if (this.active.size >= 2) break;
      if (this.active.has(key)) continue;
      this.queue.delete(key);
      const controller = new AbortController();
      this.active.set(key, { controller, record });
      void this.send(key, record, false, controller.signal).finally(() => {
        if (this.active.get(key)?.controller === controller)
          this.active.delete(key);
        this.pump();
      });
    }
  }

  private serialize(key: string, snapshot: CachedPlayRecord) {
    const token = snapshot.__local;
    return JSON.stringify({
      key,
      record: publicRecord(snapshot),
      expectedRevision: token?.expectedRevision,
      writerId: token?.writer,
      sequence: token?.sequence,
    });
  }

  private async send(
    key: string,
    snapshot: CachedPlayRecord,
    keepalive: boolean,
    signal?: AbortSignal
  ) {
    const token = snapshot.__local;
    if (!token || !this.options.isCurrent()) return;
    try {
      const response = await fetchRecordResponse(
        '/api/playrecords',
        {
          method: 'POST',
          signal,
          keepalive,
          headers: { 'Content-Type': 'application/json' },
          body: this.serialize(key, snapshot),
        },
        this.options.timeoutMs,
        this.options.fetcher
      );
      if (!this.options.isCurrent()) return;
      if (response.status !== 200 && response.status !== 409)
        throw new Error('观看记录同步失败');
      const remote = (response.data as { record?: PlayRecord | null })?.record;
      const conflict = (response.data as { conflict?: string })?.conflict;
      const records = this.options.read();
      const local = records[key];
      // Another tab may already own the latest local checkpoint.
      if (!local || local.__local?.writer !== token.writer) return;
      if (response.status === 409 && conflict === 'superseded') {
        // An older in-flight/keepalive request lost to our own newer sequence.
        records[key] = {
          ...local,
          revision: Math.max(revision(local), revision(remote)),
        };
      } else if (response.status === 409) {
        const queued = this.queue.get(key);
        if (
          queued?.__local?.writer === token.writer &&
          queued.__local.sequence <= token.sequence
        )
          this.queue.delete(key);
        // A later user action may already be based on a freshly read revision.
        // Let that action's own CAS decide; an older response cannot cancel it.
        records[key] = { ...local, __local: { ...local.__local } };
        if (local.__local.sequence === token.sequence) {
          records[key] = {
            ...local,
            __local: {
              ...local.__local,
              state: 'conflict',
              remoteRecord: remote || null,
            },
          };
        }
      } else if (remote && local.__local.sequence === token.sequence) {
        const queued = this.queue.get(key);
        if (
          queued?.__local?.writer === token.writer &&
          queued.__local.sequence <= token.sequence
        )
          this.queue.delete(key);
        records[key] =
          local.__local.state === 'conflict' ||
          revision(remote) < revision(local)
            ? { ...local, __local: { ...local.__local, state: 'conflict' } }
            : { ...remote, __local: { ...token, state: 'synced' } };
      } else if (remote) {
        records[key] = {
          ...local,
          revision: Math.max(revision(local), revision(remote)),
        };
      }
      this.options.write(records);
      this.publish();
    } catch {
      if (!this.options.isCurrent() || signal?.aborted) return;
      const records = this.options.read();
      const local = records[key];
      if (
        local?.__local?.writer === token.writer &&
        local.__local.sequence === token.sequence
      ) {
        records[key] = {
          ...local,
          __local: { ...local.__local, state: 'failed' },
        };
        this.options.write(records);
      }
      // Keep the durable checkpoint. Retry on the next save/online/exit, never by an unbounded loop.
    }
  }
}
