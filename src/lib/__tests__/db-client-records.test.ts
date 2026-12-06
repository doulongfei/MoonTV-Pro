import type { PlayRecord } from '@/lib/types';

let mockUsername = 'alice';
jest.mock('@/lib/auth', () => ({
  getAuthInfoFromBrowserCookie: () => ({ username: mockUsername }),
}));

const record: PlayRecord = {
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

it('publishes cross-tab history changes only for the active account, preserving durable expired checkpoints', async () => {
  jest.useFakeTimers();
  (window as unknown as { RUNTIME_CONFIG: unknown }).RUNTIME_CONFIG = {
    STORAGE_TYPE: 'redis',
  };
  const originalFetch = global.fetch;
  global.fetch = jest.fn(async () => ({
    status: 503,
    json: async () => ({ error: 'unavailable' }),
  })) as unknown as typeof fetch;
  const client = await import('@/lib/db.client');
  const updated = jest.fn();
  const unsubscribe = client.subscribeToDataUpdates(
    'playRecordsUpdated',
    updated
  );
  const cache = (value: PlayRecord) =>
    JSON.stringify({
      playRecords: {
        data: { 'source+film': value },
        timestamp: 1,
        version: '1.0.0',
      },
    });
  try {
    localStorage.setItem('moontv_cache_alice', cache(record));
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'moontv_cache_alice' })
    );
    expect(updated).toHaveBeenLastCalledWith({ 'source+film': record });
    mockUsername = 'bob';
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'moontv_cache_alice' })
    );
    expect(updated).toHaveBeenCalledTimes(1);
    localStorage.setItem(
      'moontv_cache_bob',
      cache({ ...record, play_time: 200 })
    );
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'moontv_cache_bob' })
    );
    expect(updated).toHaveBeenLastCalledWith({
      'source+film': { ...record, play_time: 200 },
    });
    localStorage.removeItem('moontv_cache_bob');
    await expect(client.getAllPlayRecords()).resolves.toEqual({});
    await expect(
      client.loadPlayRecord('source', 'film')
    ).resolves.toMatchObject({ status: 'error' });
  } finally {
    unsubscribe();
    global.fetch = originalFetch;
    localStorage.clear();
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});
