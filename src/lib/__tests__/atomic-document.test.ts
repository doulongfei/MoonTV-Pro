/** @jest-environment node */
import { Redis } from '@upstash/redis';

import { DOCUMENT_CAS_SCRIPT } from '../atomic-document';
import { RedisStorage } from '../redis.db';

jest.mock('@upstash/redis', () => ({ Redis: { fromEnv: jest.fn() } }));

const client = {
  get: jest.fn(),
  set: jest.fn(),
  eval: jest.fn(),
  keys: jest.fn(),
};
let storage: RedisStorage;
beforeEach(() => {
  jest.clearAllMocks();
  (Redis.fromEnv as jest.Mock).mockReturnValue(client);
  storage = new RedisStorage();
});

it('isolates the source catalog and preserves empty arrays in the exact JSON submitted to Lua', async () => {
  client.eval.mockResolvedValue([
    1,
    '{"sources":[],"jobs":[],"schemaRevision":1}',
  ]);
  const result = await storage.compareAndSetDocument('source-catalog', null, {
    sources: [],
    jobs: [],
  });
  expect(client.eval).toHaveBeenCalledWith(
    DOCUMENT_CAS_SCRIPT,
    ['admin:source-catalog'],
    [-1, '{"sources":[],"jobs":[],"schemaRevision":1}']
  );
  expect(result).toEqual({
    applied: true,
    document: { sources: [], jobs: [], schemaRevision: 1 },
  });
  expect(client.set).not.toHaveBeenCalled();
  expect(client.get).not.toHaveBeenCalled();
});

it('keeps the existing admin key, treats missing legacy revision as zero, and rejects stale legacy writers', async () => {
  client.get.mockResolvedValue({ SiteConfig: { SiteName: 'legacy' } });
  expect(await storage.getAdminConfig()).toMatchObject({ schemaRevision: 0 });
  expect(client.get).toHaveBeenCalledWith('admin:config');
  client.eval.mockResolvedValue([
    0,
    '{"schemaRevision":2,"SiteConfig":{"SiteName":"new"}}',
  ]);
  await expect(
    storage.setAdminConfig({ schemaRevision: 0 } as never)
  ).rejects.toThrow('已更新');
  expect(client.set).not.toHaveBeenCalled();
  expect(client.eval.mock.calls[0][2][0]).toBe(0);
});

it('commits credentials and configuration in the same CAS, without independent password writes', async () => {
  client.eval.mockResolvedValue([1, '{"schemaRevision":5}']);
  await storage.compareAndSetAdminAccount(4, { schemaRevision: 4 } as never, {
    action: 'create',
    username: 'alice',
    password: 'fixture-password',
  });
  expect(client.eval).toHaveBeenCalledWith(
    DOCUMENT_CAS_SCRIPT,
    ['admin:config', 'u:alice:pwd'],
    [4, '{"schemaRevision":5}', 'create', 'fixture-password']
  );
  expect(client.set).not.toHaveBeenCalled();
  client.eval.mockResolvedValue([0, '{"schemaRevision":4}', 'exists']);
  await expect(
    storage.compareAndSetAdminAccount(4, { schemaRevision: 4 } as never, {
      action: 'create',
      username: 'alice',
      password: 'replacement',
    })
  ).rejects.toThrow('用户已存在');
});

it('limits atomic account removal to its namespace and validates document names', async () => {
  client.keys.mockResolvedValue([
    'u:alice:pwd',
    'u:alice:pr:source+film',
    'u:bob:pr:private',
  ]);
  client.eval.mockResolvedValue([1, '{"schemaRevision":5}']);
  await storage.compareAndSetAdminAccount(4, { schemaRevision: 4 } as never, {
    action: 'delete',
    username: 'alice',
  });
  expect(client.eval.mock.calls[0][1]).toEqual([
    'admin:config',
    'u:alice:pwd',
    'u:alice:pr:source+film',
  ]);
  await expect(storage.readDocument('../users')).rejects.toThrow(
    'Invalid document name'
  );
});

it('does not resurrect a concurrently removed favorite during maintenance', async () => {
  client.eval.mockResolvedValue(0);
  expect(
    await storage.compareAndSetFavorite(
      'alice',
      'source+film',
      { title: 'before' } as never,
      { title: 'after' } as never
    )
  ).toBe(false);
  expect(client.eval.mock.calls[0][1]).toEqual(['u:alice:fav:source+film']);
  expect(client.eval.mock.calls[0][2]).toEqual([
    '{"title":"before"}',
    '{"title":"after"}',
  ]);
  expect(client.set).not.toHaveBeenCalled();
});
