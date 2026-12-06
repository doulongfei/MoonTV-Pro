/** @jest-environment node */
import { NextRequest } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { db } from '@/lib/db';

import { GET, POST } from '../route';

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
jest.mock('@/lib/auth', () => ({ getAuthInfoFromCookie: jest.fn() }));
jest.mock('@/lib/db', () => ({
  db: {
    getPlayRecord: jest.fn(),
    getAllPlayRecords: jest.fn(),
    compareAndSetPlayRecord: jest.fn(),
  },
}));

const record = {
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

describe('authenticated record reads and conditional writes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAuthInfoFromCookie as jest.Mock).mockReturnValue({ username: 'alice' });
  });

  it('fetches one authoritative record, retaining legacy revision zero and private cache headers', async () => {
    (db.getPlayRecord as jest.Mock).mockResolvedValue(record);
    const response = await GET(
      new NextRequest('https://tv.example/api/playrecords?key=source%2Bfilm')
    );
    expect(await response.json()).toEqual({ record, revision: 0 });
    expect(db.getPlayRecord).toHaveBeenCalledWith('alice', 'source', 'film');
    expect(db.getAllPlayRecords).not.toHaveBeenCalled();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('returns confirmed empty only after a successful lookup, and refuses a wildcard identity', async () => {
    (db.getPlayRecord as jest.Mock).mockResolvedValue(null);
    const response = await GET(
      new NextRequest('https://tv.example/api/playrecords?key=source%2Bfilm')
    );
    expect(await response.json()).toEqual({ record: null, revision: 0 });
    (getAuthInfoFromCookie as jest.Mock).mockReturnValue({ username: '*' });
    expect(
      (await GET(new NextRequest('https://tv.example/api/playrecords'))).status
    ).toBe(401);
    expect(db.getAllPlayRecords).not.toHaveBeenCalled();
  });

  it('returns conflict state without substituting a body-supplied username or dropping the expected revision', async () => {
    (db.compareAndSetPlayRecord as jest.Mock).mockResolvedValue({
      applied: false,
      record: { ...record, revision: 8 },
      conflict: 'revision',
    });
    const response = await POST(
      new NextRequest('https://tv.example/api/playrecords', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: 'source+film',
          record: { ...record, play_time: 0 },
          username: 'bob',
          expectedRevision: 7,
          writerId: 'tab-a',
          sequence: 4,
        }),
      })
    );
    expect(response.status).toBe(409);
    expect(db.compareAndSetPlayRecord).toHaveBeenCalledWith(
      'alice',
      'source',
      'film',
      expect.objectContaining({ play_time: 0 }),
      { expectedRevision: 7, writerId: 'tab-a', sequence: 4 }
    );
    expect(await response.json()).toMatchObject({
      record: { revision: 8 },
      conflict: 'revision',
    });
  });
});
