/* eslint-env serviceworker */

// Retire only this app's old next-pwa runtime caches. In particular, do not
// retain authenticated HTML/data or media from the previous blanket policy.
self.addEventListener('activate', (event) => {
  const retired = new Set([
    'start-url',
    'others',
    'apis',
    'next-data',
    'cross-origin',
    'static-data-assets',
    'static-audio-assets',
    'static-video-assets',
    'static-js-assets',
    'static-style-assets',
  ]);
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => retired.has(name))
            .map((name) => caches.delete(name))
        )
      )
  );
});
