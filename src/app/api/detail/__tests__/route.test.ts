/** @jest-environment node */
/* eslint-env jest */
import { getDetailApiSite } from '@/lib/config';
import { getDetailFromApi } from '@/lib/downstream';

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
jest.mock('@/lib/config', () => ({ getDetailApiSite: jest.fn() }));
jest.mock('@/lib/downstream', () => ({ getDetailFromApi: jest.fn() }));
const find = jest.mocked(getDetailApiSite);
const read = jest.mocked(getDetailFromApi);
const site = { key: 'a', name: 'A', api: 'https://api.example/vod' };
const request = () =>
  new Request('https://tv.example/api/detail?source=a&id=film-1&fresh=1');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('source management at the detail boundary', () => {
  it('rejects archived sources before invoking any cached metadata lookup', async () => {
    find.mockResolvedValue({ state: 'archived' });
    const response = await GET(request());
    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ code: 'SOURCE_ARCHIVED' });
    expect(read).not.toHaveBeenCalled();
  });

  it('allows paused sources to refresh details and exposes state even if metadata was cached active', async () => {
    find.mockResolvedValue({
      state: 'paused',
      site: { ...site, state: 'paused' },
    });
    read.mockResolvedValue({
      source: 'a',
      id: 'film-1',
      title: '影片',
      year: '',
      poster: '',
      source_name: 'A',
      episodes: ['https://cdn.example/1.m3u8'],
      source_state: 'active',
    });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ source_state: 'paused' });
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'paused' }),
      'film-1',
      expect.objectContaining({ fresh: true, signal: expect.any(AbortSignal) })
    );
  });

  it('keeps missing identities distinct from upstream playback failures', async () => {
    find.mockResolvedValue({ state: 'missing' });
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'SOURCE_MISSING' });
    expect(read).not.toHaveBeenCalled();
  });
});
