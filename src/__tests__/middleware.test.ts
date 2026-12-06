/** @jest-environment node */
import { NextRequest } from 'next/server';

import { middleware } from '@/middleware';

jest.mock('next/server', () => {
  // Jest 27's node sandbox does not inherit Node's Web Fetch globals. Use the
  // same bundled web primitives as Next, while keeping its real request/response.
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

const originalStorage = process.env.NEXT_PUBLIC_STORAGE_TYPE;

describe('public player build assets and authentication boundaries', () => {
  beforeEach(() => {
    // Non-local storage always requires a valid session, regardless of PASSWORD.
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'upstash';
  });

  afterEach(() => {
    if (originalStorage === undefined)
      delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
    else process.env.NEXT_PUBLIC_STORAGE_TYPE = originalStorage;
  });

  it.each([
    '/sw.js',
    '/sw.js?v=release',
    '/workbox-13ac87ef.js',
    '/player/pwa-cleanup-v2.js',
    '/player/pwa-cleanup-v2.js?revision=build',
    '/player/hls-1.6.6.worker.js',
    '/player/hls-1.6.6.worker.js?revision=build',
  ])(
    'serves the exact public build asset %s without a session',
    async (path) => {
      const response = await middleware(
        new NextRequest(`https://tv.example${path}`)
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('x-middleware-next')).toBe('1');
      expect(response.headers.get('location')).toBeNull();
    }
  );

  it.each([
    '/api/detail?source=source-a&id=film-1',
    '/api/search/v2?q=film',
    '/api/playrecords',
    '/api/image-proxy?url=https%3A%2F%2Fcdn.example%2Fimage.jpg',
    '/api/player/hls-1.6.6.worker.js',
  ])('keeps media and account API %s authenticated', async (path) => {
    const response = await middleware(
      new NextRequest(`https://tv.example${path}`)
    );
    expect(response.status).toBe(401);
    expect(await response.text()).toBe('Unauthorized');
  });

  it.each([
    '/sw.js/private',
    '/sw.js.backup',
    '/workbox-not-a-build.js',
    '/workbox-1234.js/private',
    '/worker-build_A123-x.js/private',
    '/worker-build_A123-x.js.bak',
    '/worker-.js',
    '/worker-build%2fprivate.js',
    '/worker-build_A123-x.js',
    '/player/pwa-cleanup-v2.js/private',
    '/player/pwa-cleanup-v2.js.bak',
    '/player/hls-1.6.6.worker.js/private',
    '/player/hls-1.6.6.worker.js.bak',
    '/player/hls-1.6.6.worker.js%2fprivate',
    '/player/private.mp4',
    '/play?source=source-a&id=film-1',
  ])('rejects protected paths and asset lookalikes: %s', async (path) => {
    const response = await middleware(
      new NextRequest(`https://tv.example${path}`)
    );
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get('location') || '');
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('redirect')).toBe(path);
  });
});
