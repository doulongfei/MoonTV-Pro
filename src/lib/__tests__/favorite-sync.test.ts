import { FavoriteSync } from '../favorite-sync';
import type { Favorite } from '../types';

const favorite: Favorite = {
  title: '电影',
  source_name: 'A',
  year: '2026',
  cover: '',
  total_episodes: 1,
  save_time: 1,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function setup(initial: Record<string, Favorite> | null = null) {
  let data = initial;
  const options = {
    read: () => data,
    write: jest.fn((value) => {
      data = value;
    }),
    publish: jest.fn(),
    isCurrent: jest.fn(() => true),
    fetch: jest.fn(async () => ({} as Record<string, Favorite>)),
    mutate: jest.fn(
      async (_key: string | null, _value: Favorite | null): Promise<void> =>
        undefined
    ),
  };
  return { client: new FavoriteSync(options), options };
}

it('shares one cold read across a grid of cards and reuses its recent snapshot', async () => {
  const request = deferred<Record<string, Favorite>>();
  const { client, options } = setup();
  options.fetch.mockReturnValue(request.promise);
  const reads = Array.from({ length: 24 }, () => client.get());
  await Promise.resolve();
  expect(options.fetch).toHaveBeenCalledTimes(1);
  request.resolve({ a: favorite });
  await expect(Promise.all(reads)).resolves.toHaveLength(24);
  await client.get();
  expect(options.fetch).toHaveBeenCalledTimes(1);
});

it('never restores a removed favorite from a GET that started before the mutation', async () => {
  const read = deferred<Record<string, Favorite>>();
  const write = deferred<void>();
  const { client, options } = setup({ a: favorite });
  options.fetch.mockReturnValue(read.promise);
  options.mutate.mockReturnValue(write.promise);
  const refresh = client.get({ fresh: true });
  await Promise.resolve();
  const remove = client.mutate('a', null);
  read.resolve({ a: favorite });
  await expect(refresh).resolves.toEqual({});
  expect(client.snapshot()).toEqual({});
  write.resolve();
  await remove;
});

it('serializes rapid writes and an older failure does not roll back a newer choice', async () => {
  const first = deferred<void>();
  const { client, options } = setup({ a: favorite });
  options.mutate.mockReturnValueOnce(first.promise);
  const remove = client.mutate('a', null);
  const failure = expect(remove).rejects.toThrow('network');
  const updated = { ...favorite, title: '新的收藏' };
  const restore = client.mutate('a', updated);
  await Promise.resolve();
  expect(options.mutate).toHaveBeenCalledTimes(1);
  first.reject(new Error('network'));
  await failure;
  await restore;
  expect(client.snapshot()).toEqual({ a: updated });
  expect(
    options.mutate.mock.calls.map(([key, value]) => [key, value?.title])
  ).toEqual([
    ['a', undefined],
    ['a', '新的收藏'],
  ]);
});

it('rolls back a failed clear without losing favorites added after clear began', async () => {
  const first = deferred<void>();
  const { client, options } = setup({ a: favorite });
  options.mutate.mockReturnValueOnce(first.promise);
  const clear = client.mutate(null, null);
  const rejected = expect(clear).rejects.toThrow('network');
  const added = client.mutate('b', favorite);
  await Promise.resolve();
  first.reject(new Error('network'));
  await rejected;
  await added;
  expect(client.snapshot()).toEqual({ a: favorite, b: favorite });
});

it('rejects an unavailable first read instead of returning an empty favorite collection', async () => {
  const { client, options } = setup();
  options.fetch.mockRejectedValue(new Error('offline'));
  await expect(client.get()).rejects.toThrow('offline');
  expect(client.snapshot()).toBeNull();
  expect(options.write).not.toHaveBeenCalled();
});

it('does not publish an old account response or overwrite an external tab mutation', async () => {
  const read = deferred<Record<string, Favorite>>();
  const { client, options } = setup();
  options.fetch.mockReturnValue(read.promise);
  const request = client.get();
  await Promise.resolve();
  options.isCurrent.mockReturnValue(false);
  read.resolve({ a: favorite });
  await expect(request).rejects.toThrow('登录状态');
  expect(options.write).not.toHaveBeenCalled();
  options.isCurrent.mockReturnValue(true);
  const next = deferred<Record<string, Favorite>>();
  options.fetch.mockReturnValue(next.promise);
  const refresh = client.refresh();
  await Promise.resolve();
  client.externalUpdate({ b: favorite });
  next.resolve({ a: favorite });
  await expect(refresh).resolves.toEqual({ b: favorite });
});

it('does not roll back a newer cross-tab choice when an older local mutation fails', async () => {
  const first = deferred<void>();
  const { client, options } = setup({ a: favorite });
  options.mutate.mockReturnValue(first.promise);
  const mutation = client.mutate('a', null);
  const failed = expect(mutation).rejects.toThrow('offline');
  await Promise.resolve();
  const newer = { ...favorite, title: '另一标签的新选择' };
  client.externalUpdate({ a: newer });
  first.reject(new Error('offline'));
  await failed;
  expect(client.snapshot()).toEqual({ a: newer });
});

it('a failed removal cannot resurrect a favorite after a later clear succeeds', async () => {
  const first = deferred<void>();
  const { client, options } = setup({ a: favorite });
  options.mutate.mockReturnValueOnce(first.promise);
  const remove = client.mutate('a', null);
  const failed = expect(remove).rejects.toThrow('offline');
  const clear = client.mutate(null, null);
  await Promise.resolve();
  first.reject(new Error('offline'));
  await failed;
  await clear;
  expect(client.snapshot()).toEqual({});
});

it('restores the confirmed snapshot when both queued removal and clear fail', async () => {
  const first = deferred<void>();
  const { client, options } = setup({ a: favorite });
  options.mutate
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new Error('clear offline'));
  const remove = client.mutate('a', null);
  const failedRemove = expect(remove).rejects.toThrow('offline');
  const clear = client.mutate(null, null);
  const failedClear = expect(clear).rejects.toThrow('clear offline');
  await Promise.resolve();
  first.reject(new Error('offline'));
  await failedRemove;
  await failedClear;
  expect(client.snapshot()).toEqual({ a: favorite });
});
