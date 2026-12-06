/** @jest-environment node */
/* eslint-env jest */
/* eslint-disable @typescript-eslint/no-var-requires */

export {};

// Inspect the policy supplied to Workbox without running a webpack build.
jest.mock('next-pwa', () => (policy: unknown) => (config: object) => ({
  ...config,
  policy,
}));
const { policy } = require('../../next.config');

function strategy(path: string, destination = '', mode = 'cors') {
  return policy.runtimeCaching.find(
    (rule: { urlPattern: (context: unknown) => boolean }) =>
      rule.urlPattern({
        url: new URL(path, 'https://tv.example'),
        request: { destination, mode },
      })
  ).handler;
}

describe('authenticated playback service worker policy', () => {
  beforeAll(() =>
    Object.assign(globalThis, {
      self: { location: { origin: 'https://tv.example' } },
    })
  );

  it.each([
    ['/play?source=a&id=1', 'document', 'navigate'],
    ['/api/playrecords', '', 'cors'],
    ['/play?_rsc=123', '', 'cors'],
    ['/_next/data/build/play.json', '', 'cors'],
    ['https://cdn.invalid/index.m3u8?token=private', '', 'cors'],
    ['https://cdn.invalid/key', '', 'cors'],
    ['https://cdn.invalid/movie.mp4', 'video', 'cors'],
  ])(
    'never falls back to cached authenticated or media data: %s',
    (path, destination, mode) => {
      expect(strategy(path, destination, mode)).toBe('NetworkOnly');
    }
  );

  it('retains only explicit static assets and does not reload when connectivity returns', () => {
    expect(strategy('/_next/static/chunks/hashed.js', 'script')).toBe(
      'CacheFirst'
    );
    expect(strategy('/player/hls-1.6.6.worker.js', 'worker')).toBe(
      'CacheFirst'
    );
    expect(strategy('/poster.jpg', 'image')).toBe('StaleWhileRevalidate');
    expect(strategy('/unknown.js', 'script')).toBe('NetworkOnly');
    expect(policy.cacheStartUrl).toBe(false);
    expect(policy.dynamicStartUrl).toBe(false);
    expect(policy.cacheOnFrontEndNav).toBe(false);
    expect(policy.reloadOnOnline).toBe(false);
    expect(policy.importScripts).toEqual(['/player/pwa-cleanup-v2.js']);
  });
});
