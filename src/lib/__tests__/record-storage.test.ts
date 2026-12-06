/** @jest-environment node */
import { Redis } from '@upstash/redis';

import { PLAY_RECORD_CAS_SCRIPT } from '@/lib/play-record-cas';
import { parsePlayRecordWrite } from '@/lib/play-record-validation';
import { RedisStorage } from '@/lib/redis.db';
import type { PlayRecord } from '@/lib/types';
import { escapeRedisGlob, isValidUsername } from '@/lib/username';

jest.mock('@upstash/redis', () => ({ Redis: { fromEnv: jest.fn() } }));

const sample: PlayRecord = {
  title: 'Film',
  source_name: 'Source',
  cover: '',
  year: '2026',
  index: 3,
  total_episodes: 8,
  play_time: 120,
  total_time: 1200,
  save_time: 1000,
  search_title: 'Film',
};

/** Redis glob matching for the fixture keys, including wildcards in the middle. */
function globMatches(pattern: string, value: string) {
  let regex = '^';
  const literal = (char: string) => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '\\') regex += literal(pattern[++i] || '');
    else if (char === '*') regex += '.*';
    else if (char === '?') regex += '.';
    else regex += literal(char);
  }
  return new RegExp(`${regex}$`).test(value);
}

function fakeRedis() {
  const data = new Map<string, unknown>([
    ['u:alice:pr:source+film', sample],
    ['u:alice:fav:source+film', { title: 'private favorite' }],
    ['u:alice:sh', ['private search']],
    ['u:alice:pwd', 'fixture-password'],
    ['u:小明:pr:source+film', { ...sample, play_time: 42 }],
  ]);
  const client = {
    get: jest.fn(async (key: string) => data.get(key) || null),
    set: jest.fn(async (key: string, value: unknown) => {
      data.set(key, value);
    }),
    keys: jest.fn(async (pattern: string) =>
      Array.from(data.keys()).filter((key) => globMatches(pattern, key))
    ),
    mget: jest.fn(async (...keys: string[]) =>
      keys.map((key) => data.get(key))
    ),
    del: jest.fn(async (...keys: string[]) => {
      keys.forEach((key) => data.delete(key));
    }),
    lrange: jest.fn(async (key: string) => data.get(key) || []),
    eval: jest.fn(),
  };
  (Redis.fromEnv as jest.Mock).mockReturnValue(client);
  return { data, client, storage: new RedisStorage() };
}

describe('record/account storage isolation', () => {
  it.each(['*', 'a?ice', '[ab]', 'x:y', 'a\\b', 'a\n', ' alice'])(
    'rejects unsafe account creation %j',
    async (username) => {
      const test = fakeRedis();
      expect(isValidUsername(username)).toBe(false);
      await expect(test.storage.registerUser(username, 'test')).rejects.toThrow(
        '用户名'
      );
      expect(test.client.set).not.toHaveBeenCalled();
    }
  );

  it('cannot read or delete another account through a signed legacy wildcard username', async () => {
    const test = fakeRedis();
    expect(globMatches('u:*:pr:*', 'u:alice:pr:source+film')).toBe(true);
    expect(await test.storage.getAllPlayRecords('*')).toEqual({});
    expect(await test.storage.getAllFavorites('*')).toEqual({});
    expect(await test.storage.getSearchHistory('*')).toEqual([]);
    await test.storage.deleteUser('*');
    expect(test.data.get('u:alice:pr:source+film')).toEqual(sample);
    expect(test.data.get('u:alice:fav:source+film')).toEqual({
      title: 'private favorite',
    });
    expect(test.data.get('u:alice:sh')).toEqual(['private search']);
  });

  it('keeps ordinary existing account namespaces and records unchanged', async () => {
    const test = fakeRedis();
    expect(await test.storage.getAllPlayRecords('alice')).toEqual({
      'source+film': sample,
    });
    expect(await test.storage.getAllPlayRecords('小明')).toEqual({
      'source+film': { ...sample, play_time: 42 },
    });
    expect(escapeRedisGlob('u:a*?[]\\:pr:')).toBe('u:a\\*\\?\\[\\]\\\\:pr:');
  });

  it('uses one atomic eval for a legacy revision-zero record, without a read-then-set race', async () => {
    const test = fakeRedis();
    test.client.eval.mockResolvedValue([
      1,
      JSON.stringify({
        ...sample,
        revision: 1,
        __sync: { writer: 'tab-a', sequence: 1 },
      }),
    ]);
    const result = await test.storage.compareAndSetPlayRecord(
      'alice',
      'source+film',
      sample,
      {
        expectedRevision: 0,
        writerId: 'tab-a',
        sequence: 1,
      }
    );
    expect(test.client.eval).toHaveBeenCalledWith(
      PLAY_RECORD_CAS_SCRIPT,
      ['u:alice:pr:source+film'],
      [JSON.stringify(sample), 0, 'tab-a', 1]
    );
    expect(test.client.get).not.toHaveBeenCalled();
    expect(test.client.set).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: true,
      record: { ...sample, revision: 1 },
    });
    expect(result.record).not.toHaveProperty('__sync');
  });

  it('propagates a revision conflict and prevents the legacy/cron writer from bypassing CAS', async () => {
    const test = fakeRedis();
    test.client.eval.mockResolvedValue([
      0,
      JSON.stringify({ ...sample, revision: 4 }),
      'revision',
    ]);
    expect(
      await test.storage.compareAndSetPlayRecord(
        'alice',
        'source+film',
        sample,
        { expectedRevision: 2 }
      )
    ).toMatchObject({
      applied: false,
      conflict: 'revision',
      record: { revision: 4 },
    });
    await expect(
      test.storage.setPlayRecord('alice', 'source+film', {
        ...sample,
        revision: 2,
      })
    ).rejects.toThrow('已被更新');
    expect(test.client.set).not.toHaveBeenCalled();
  });

  it('allows an intentional seek to zero and whitelists identity without accepting private writer fields', () => {
    const parsed = parsePlayRecordWrite({
      key: '中文源+film',
      expectedRevision: 4,
      writerId: 'tab-a',
      sequence: 2,
      record: {
        ...sample,
        play_time: 0,
        episode_title: '第3集',
        episode_key: 'episode:3',
        episode_identity_version: 1,
        __sync: { writer: 'forged', sequence: 999 },
        revision: 99,
      },
    });
    expect(parsed).toMatchObject({
      condition: { expectedRevision: 4 },
      record: { play_time: 0, episode_key: 'episode:3' },
    });
    expect(parsed?.record).not.toHaveProperty('__sync');
    expect(parsed?.record).not.toHaveProperty('revision');
  });
});
