/** @type {import('next').NextConfig} */
/* eslint-disable @typescript-eslint/no-var-requires */
const nextConfig = {
  output: 'standalone',
  env: {
    // Public provenance only. Never embed deployment credentials in the client.
    NEXT_PUBLIC_BUILD_VERSION:
      process.env.VERCEL_GIT_COMMIT_SHA ||
      process.env.GITHUB_SHA ||
      process.env.NEXT_PUBLIC_BUILD_VERSION ||
      'local-development',
  },
  eslint: {
    dirs: ['src'],
  },

  reactStrictMode: false,
  swcMinify: true,

  // Uncoment to add domain whitelist
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
      {
        protocol: 'http',
        hostname: '**',
      },
    ],
  },

  webpack(config) {
    // Grab the existing rule that handles SVG imports
    const fileLoaderRule = config.module.rules.find((rule) =>
      rule.test?.test?.('.svg')
    );

    config.module.rules.push(
      // Reapply the existing rule, but only for svg imports ending in ?url
      {
        ...fileLoaderRule,
        test: /\.svg$/i,
        resourceQuery: /url/, // *.svg?url
      },
      // Convert all other *.svg imports to React components
      {
        test: /\.svg$/i,
        issuer: { not: /\.(css|scss|sass)$/ },
        resourceQuery: { not: /url/ }, // exclude if *.svg?url
        loader: '@svgr/webpack',
        options: {
          dimensions: false,
          titleProp: true,
        },
      }
    );

    // Modify the file loader rule to ignore *.svg, since we have it handled now.
    fileLoaderRule.exclude = /\.svg$/i;

    config.resolve.fallback = {
      ...config.resolve.fallback,
      net: false,
      tls: false,
      crypto: false,
    };

    return config;
  },
};

const withPWA = require('next-pwa')({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  register: true,
  skipWaiting: true,
  // This plain service-worker script needs no extra Babel compilation pipeline.
  importScripts: ['/player/pwa-cleanup-v2.js'],
  cacheStartUrl: false,
  dynamicStartUrl: false,
  cacheOnFrontEndNav: false,
  // Reconnecting the network must not reload an active player.
  reloadOnOnline: false,
  // Only explicit static assets may be cached. Navigation, RSC/data, APIs,
  // signed media and unknown requests must never use old authenticated content.
  runtimeCaching: [
    {
      urlPattern: ({ url, request }) =>
        request.mode === 'navigate' ||
        request.destination === 'document' ||
        url.pathname.startsWith('/api/') ||
        url.pathname.startsWith('/_next/data/') ||
        request.destination === '' ||
        request.destination === 'video' ||
        request.destination === 'audio' ||
        /\.(?:m3u8|ts|m4s|mp4|mp3|webm|aac|key)$/i.test(url.pathname),
      handler: 'NetworkOnly',
    },
    {
      urlPattern: ({ url, request }) =>
        url.origin === self.location.origin &&
        (url.pathname.startsWith('/_next/static/') ||
          /^\/player\/hls-[\w.-]+\.worker\.js$/.test(url.pathname)) &&
        ['script', 'style', 'worker', 'font'].includes(request.destination),
      handler: 'CacheFirst',
      options: {
        cacheName: 'moontv-versioned-static-v2',
        expiration: { maxEntries: 96, maxAgeSeconds: 30 * 24 * 60 * 60 },
      },
    },
    {
      urlPattern: ({ request }) => request.destination === 'image',
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'moontv-images-v2',
        expiration: { maxEntries: 64, maxAgeSeconds: 24 * 60 * 60 },
      },
    },
    { urlPattern: () => true, handler: 'NetworkOnly' },
  ],
});

module.exports = withPWA(nextConfig);
