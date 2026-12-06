/** @jest-environment node */
import { NextRequest } from 'next/server';

import { db } from '@/lib/db';
import { fetchVideoDetail } from '@/lib/fetchVideoDetail';

import { GET } from '../route';

jest.mock('next/server', () => {
  const primitives = jest.requireActual(
    'next/dist/compiled/@edge-runtime/primitives'
  );
  Object.assign(globalThis, {
    Request: primitives.Request,
    Response: primitives.Response,
    Headers: primitives.Headers,
  });
  return jest.requireActual('next/server');
});
jest.mock('@/lib/config', () => ({
  getConfigFresh: jest.fn(),
  ConfigConflictError: class extends Error {},
}));
jest.mock('@/lib/db', () => ({
  db: {
    getAllUsers: jest.fn(),
    getAllPlayRecords: jest.fn(),
    getAllFavorites: jest.fn(),
    compareAndSetPlayRecord: jest.fn(),
    refreshFavoriteIfUnchanged: jest.fn(),
  },
}));
jest.mock('@/lib/fetchVideoDetail', () => ({ fetchVideoDetail: jest.fn() }));

const request = (signal?: AbortSignal) =>
  new NextRequest('https://tv.example/api/cron', {
    headers: { authorization: 'Bearer fixture-cron-secret' },
    signal,
  });
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
beforeEach(() => {
  jest.clearAllMocks();
  process.env.CRON_SECRET = 'fixture-cron-secret';
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'upstash';
  delete process.env.USERNAME;
  (db.getAllUsers as jest.Mock).mockResolvedValue(['alice']);
  (db.getAllPlayRecords as jest.Mock).mockResolvedValue({
    'source+film': { title: 'Film', total_episodes: 1, revision: 4 },
  });
  (db.getAllFavorites as jest.Mock).mockResolvedValue({});
  (db.compareAndSetPlayRecord as jest.Mock).mockResolvedValue({
    applied: true,
  });
});
afterEach(() => {
  delete process.env.CRON_SECRET;
  delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
});

it('rejects unauthenticated requests without starting work', async () => {
  expect(
    (await GET(new NextRequest('https://tv.example/api/cron'))).status
  ).toBe(401);
  expect(db.getAllUsers).not.toHaveBeenCalled();
});

it('does not claim completion before metadata and conditional record writes finish', async () => {
  let finish: (detail: unknown) => void = () => undefined;
  (fetchVideoDetail as jest.Mock).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  let settled = false;
  const response = GET(request()).then((value) => {
    settled = true;
    return value;
  });
  await flush();
  expect(settled).toBe(false);
  expect(db.compareAndSetPlayRecord).not.toHaveBeenCalled();
  finish({ episodes: ['one', 'two'] });
  expect(await (await response).json()).toMatchObject({
    success: true,
    state: 'completed',
    processed: 1,
    updated: 1,
  });
  expect(db.compareAndSetPlayRecord).toHaveBeenCalledWith(
    'alice',
    'source',
    'film',
    expect.objectContaining({ total_episodes: 2 }),
    { expectedRevision: 4 }
  );
});

it('reports partial work when metadata fails, and aborting stops new writes', async () => {
  (fetchVideoDetail as jest.Mock).mockRejectedValueOnce(
    new Error('upstream failed')
  );
  expect(await (await GET(request())).json()).toMatchObject({
    success: false,
    state: 'partial',
    errors: 1,
    partial: true,
  });
  (fetchVideoDetail as jest.Mock).mockReturnValue(new Promise(() => undefined));
  const controller = new AbortController();
  const pending = GET(request(controller.signal));
  await flush();
  controller.abort();
  expect(await (await pending).json()).toMatchObject({
    success: false,
    state: 'partial',
    partial: true,
  });
  expect(db.compareAndSetPlayRecord).not.toHaveBeenCalled();
});
