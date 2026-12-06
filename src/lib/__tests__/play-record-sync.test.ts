import { CachedPlayRecords, PlayRecordSync } from '@/lib/play-record-sync';
import type { PlayRecord } from '@/lib/types';

const key = 'source+film';
const record = (time: number, revision?: number): PlayRecord => ({
  title: 'Film',
  source_name: 'Source',
  year: '2026',
  cover: '',
  index: 3,
  total_episodes: 8,
  play_time: time,
  total_time: 1200,
  save_time: time + 1000,
  search_title: 'Film',
  ...(revision !== undefined ? { revision } : {}),
});
const ticks = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function setup(initial: CachedPlayRecords = {}, writerId = 'tab-a') {
  let stored = initial;
  let current = true;
  const requests: {
    path: string;
    init: RequestInit;
    resolve: (value: Response) => void;
  }[] = [];
  const fetcher = jest.fn(
    (path: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve) =>
        requests.push({ path: String(path), init: init || {}, resolve })
      )
  );
  const options = {
    read: () => JSON.parse(JSON.stringify(stored)) as CachedPlayRecords,
    write: (value: CachedPlayRecords) => {
      stored = JSON.parse(JSON.stringify(value));
    },
    publish: jest.fn(),
    isCurrent: () => current,
    fetcher: fetcher as typeof fetch,
    writerId,
  };
  return {
    sync: new PlayRecordSync(options),
    options,
    requests,
    stored: () => stored,
    switchAccount: () => {
      current = false;
    },
    reply: (index: number, status: number, data: unknown) =>
      requests[index].resolve({ status, json: async () => data } as Response),
  };
}

describe('durable playback checkpoint synchronization', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('does not let an older GET overwrite a new local checkpoint or its later acknowledgement', async () => {
    const test = setup({ [key]: record(100, 1) });
    const refresh = test.sync.refresh();
    test.sync.save(key, record(120));
    test.sync.flush();
    expect(test.sync.records()[key].play_time).toBe(120);
    test.reply(1, 200, { record: record(120, 3) });
    await ticks();
    test.reply(0, 200, { [key]: record(110, 2) });
    await refresh;
    expect(test.sync.records()[key]).toMatchObject({
      play_time: 120,
      revision: 3,
    });
  });

  it('coalesces pending snapshots while a hung POST is bounded and never blocks local saving', async () => {
    const test = setup();
    test.sync.save(key, record(100));
    test.sync.save(key, record(110));
    test.sync.save(key, record(120));
    test.sync.flush();
    expect(test.requests).toHaveLength(1);
    expect(JSON.parse(String(test.requests[0].init.body))).toMatchObject({
      record: { play_time: 120 },
      sequence: 3,
    });
    test.sync.save(key, record(130));
    test.sync.save(key, record(140));
    expect(test.sync.records()[key].play_time).toBe(140);
    jest.advanceTimersByTime(8000);
    await ticks();
    expect(test.requests[0].init.signal?.aborted).toBe(true);
    expect(test.requests).toHaveLength(2);
    expect(JSON.parse(String(test.requests[1].init.body))).toMatchObject({
      record: { play_time: 140 },
      sequence: 5,
    });
    test.reply(1, 200, { record: record(140, 1) });
    await ticks();
    expect(test.stored()[key].__local?.state).toBe('synced');
  });

  it('distinguishes unavailable, aborted and confirmed empty history', async () => {
    const test = setup();
    const failed = test.sync.load(key);
    test.reply(0, 503, { error: 'unavailable' });
    expect(await failed).toMatchObject({ status: 'error' });
    const empty = test.sync.load(key);
    test.reply(1, 200, { record: null });
    expect(await empty).toEqual({ status: 'empty' });
    const controller = new AbortController();
    const aborted = test.sync.load(key, controller.signal);
    controller.abort();
    expect(await aborted).toMatchObject({ status: 'error' });
    expect(test.requests[2].init.signal?.aborted).toBe(true);
  });

  it('does not propagate an old revision conflict to a newer action based on a fresh revision', async () => {
    const test = setup();
    test.sync.save(key, record(100));
    test.sync.flush();
    // A newer explicit action has already confirmed revision 1 elsewhere in the UI.
    test.sync.save(key, record(120, 1));
    test.reply(0, 409, { record: record(110, 1), conflict: 'revision' });
    await ticks();
    expect(test.requests).toHaveLength(2);
    expect(JSON.parse(String(test.requests[1].init.body))).toMatchObject({
      expectedRevision: 1,
      sequence: 2,
      record: { play_time: 120 },
    });
    test.reply(1, 200, { record: record(120, 2) });
    await ticks();
    expect(test.stored()[key].__local?.state).toBe('synced');
  });

  it('preserves a conflicting local checkpoint without blindly rebasing and replaying it', async () => {
    const test = setup();
    test.sync.save(key, record(120));
    test.sync.flush();
    test.reply(0, 409, { record: record(110, 5), conflict: 'revision' });
    await ticks();
    test.sync.flush();
    expect(test.requests).toHaveLength(1);
    expect(test.sync.records()[key]).toMatchObject({
      play_time: 120,
      revision: 0,
    });
    expect(test.stored()[key].__local?.state).toBe('conflict');
    test.sync.save(key, record(0, 5));
    test.sync.flush();
    expect(JSON.parse(String(test.requests[1].init.body))).toMatchObject({
      expectedRevision: 5,
      record: { play_time: 0 },
    });
  });

  it('uses the newest exit checkpoint and ignores the superseded older response', async () => {
    const test = setup();
    test.sync.save(key, record(100));
    test.sync.flush();
    test.sync.save(key, record(120));
    test.sync.flush({ keepalive: true });
    test.sync.flush({ keepalive: true });
    expect(test.requests).toHaveLength(2);
    expect(test.requests[1].init.keepalive).toBe(true);
    test.reply(1, 200, { record: record(120, 1) });
    await ticks();
    test.reply(0, 409, { record: record(120, 1), conflict: 'superseded' });
    await ticks();
    expect(test.sync.records()[key].play_time).toBe(120);
    expect(test.stored()[key].__local?.state).toBe('synced');
  });

  it('resumes durable failed writes after rebuilding the client, retaining their original CAS identity', async () => {
    const test = setup(
      {
        [key]: {
          ...record(120, 2),
          __local: {
            writer: 'closed-tab',
            sequence: 7,
            expectedRevision: 2,
            state: 'failed',
          },
        },
      },
      'new-tab'
    );
    test.sync.flush();
    expect(JSON.parse(String(test.requests[0].init.body))).toMatchObject({
      writerId: 'closed-tab',
      sequence: 7,
      expectedRevision: 2,
    });
    test.reply(0, 200, { record: record(120, 3) });
    await ticks();
    expect(test.stored()[key].__local?.state).toBe('synced');
  });

  it.each(['remote', 'local'] as const)(
    'requires an explicit %s conflict choice before a rebuilt client can write against the new revision',
    async (choice) => {
      const test = setup(
        {
          [key]: {
            ...record(100, 0),
            __local: {
              writer: 'closed-tab',
              sequence: 7,
              expectedRevision: 0,
              state: 'failed',
            },
          },
        },
        'new-tab'
      );
      const load = test.sync.load(key);
      test.reply(0, 200, { record: record(200, 1) });
      const result = await load;
      expect(result).toMatchObject({
        status: 'conflict',
        record: { play_time: 200, revision: 1 },
        localRecord: { play_time: 100, revision: 0 },
      });
      jest.advanceTimersByTime(100);
      await ticks();
      expect(test.requests).toHaveLength(1); // no implicit rebase/POST before a choice
      if (result.status !== 'conflict') throw new Error('expected conflict');
      const selected = choice === 'remote' ? result.record : result.localRecord;
      if (!selected) throw new Error('expected a selectable record');
      test.sync.save(key, {
        ...selected,
        revision: result.record?.revision || 0,
      });
      test.sync.flush();
      expect(JSON.parse(String(test.requests[1].init.body))).toMatchObject({
        expectedRevision: 1,
        writerId: 'new-tab',
        record: { play_time: choice === 'remote' ? 200 : 100 },
      });
      test.reply(1, 200, { record: { ...selected, revision: 2 } });
      await ticks();
      expect(test.stored()[key].__local?.state).toBe('synced');
    }
  );

  it('preserves a newly observed remote conflict when an older keepalive acknowledgement arrives', async () => {
    const test = setup();
    test.sync.save(key, record(100));
    test.sync.flush({ keepalive: true });
    const load = test.sync.load(key);
    test.reply(1, 200, { record: record(200, 2) });
    expect(await load).toMatchObject({ status: 'conflict' });
    test.reply(0, 200, { record: record(100, 1) });
    await ticks();
    expect(test.stored()[key].__local).toMatchObject({
      state: 'conflict',
      remoteRecord: { play_time: 200, revision: 2 },
    });
    expect(test.sync.records()[key]).toMatchObject({
      play_time: 100,
      revision: 0,
    });
  });

  it('honors a confirmed server deletion and requires explicit revision zero to recreate a dirty record', async () => {
    const clean = setup({ [key]: record(100, 5) });
    const removed = clean.sync.load(key);
    clean.reply(0, 200, { record: null });
    expect(await removed).toEqual({ status: 'empty' });
    expect(clean.sync.records()).toEqual({});

    const dirty = setup({
      [key]: {
        ...record(100, 5),
        __local: {
          writer: 'closed-tab',
          sequence: 2,
          expectedRevision: 5,
          state: 'failed',
        },
      },
    });
    const load = dirty.sync.load(key);
    dirty.reply(0, 200, { record: null });
    const result = await load;
    expect(result).toMatchObject({ status: 'conflict', record: null });
    if (result.status !== 'conflict') throw new Error('expected conflict');
    dirty.sync.save(key, { ...result.localRecord, revision: 0 });
    dirty.sync.flush();
    expect(JSON.parse(String(dirty.requests[1].init.body))).toMatchObject({
      expectedRevision: 0,
    });
  });

  it('keeps an explicit new playback local until its baseline is known, then sends the latest checkpoint', async () => {
    const test = setup();
    test.sync.save(key, record(0), { localOnly: true });
    const baseline = test.sync.load(key);
    test.sync.save(key, record(16), { localOnly: true });
    test.sync.flush();
    test.sync.flush({ keepalive: true });
    expect(test.requests).toHaveLength(1); // only the GET, even at page exit
    expect(test.stored()[key].__local?.state).toBe('unconfirmed');
    test.reply(0, 200, { record: record(200, 5) });
    const loaded = await baseline;
    expect(loaded).toMatchObject({ status: 'conflict' });
    // The generation's explicit action uses its current 16s, never the request's 0s/remote 200s.
    test.sync.save(key, record(16, 5));
    test.sync.flush();
    expect(JSON.parse(String(test.requests[1].init.body))).toMatchObject({
      expectedRevision: 5,
      record: { play_time: 16 },
    });
    test.reply(1, 200, { record: record(16, 6) });
    await ticks();
    test.sync.save(key, record(26, 5)); // the Target may retain its initial confirmed base
    test.sync.flush();
    expect(JSON.parse(String(test.requests[2].init.body))).toMatchObject({
      expectedRevision: 6,
      record: { play_time: 26 },
    });
  });

  it('does not apply an account A response after the active account changes', async () => {
    const test = setup({ [key]: record(100, 1) });
    const result = test.sync.load(key);
    test.switchAccount();
    test.reply(0, 200, { record: record(200, 2) });
    expect(await result).toMatchObject({ status: 'error' });
    expect(test.stored()[key].play_time).toBe(100);
    expect(test.options.publish).not.toHaveBeenCalled();
  });

  it('bounds the total keepalive payload and leaves unsent checkpoints in local storage', async () => {
    const test = setup();
    for (let i = 0; i < 10; i++)
      test.sync.save(`source+${i}`, { ...record(i), cover: 'x'.repeat(8000) });
    test.sync.flush({ keepalive: true });
    const bytes = test.requests.reduce(
      (total, request) => total + String(request.init.body).length * 3,
      0
    );
    expect(bytes).toBeLessThanOrEqual(48 * 1024);
    expect(test.requests.length).toBeLessThan(10);
    expect(Object.keys(test.sync.records())).toHaveLength(10);
    test.requests.forEach((_, index) =>
      test.reply(index, 200, { record: null })
    );
    await ticks();
  });
});
