/** @jest-environment node */
import { createHmac } from 'crypto';
import { NextRequest } from 'next/server';

import {
  GET as resetGet,
  POST as resetPost,
} from '@/app/api/admin/reset/route';

import { requireAdmin, requireSameOrigin } from '../admin-auth';
import { getConfigFresh, resetConfig } from '../config';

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
jest.mock('../config', () => ({
  getConfigFresh: jest.fn(),
  resetConfig: jest.fn(),
  ConfigConflictError: class extends Error {
    status = 409;
    code = 'CONFIG_CONFLICT';
    constructor(readonly latestRevision: number) {
      super('配置已被其他操作更新');
    }
  },
}));

const currentConfig = () => ({
  schemaRevision: 8,
  UserConfig: {
    Users: [{ username: 'manager', role: 'admin', banned: false }],
  },
});
function request(
  username = 'manager',
  options: {
    origin?: string;
    signature?: string;
    method?: string;
    body?: unknown;
    role?: string;
  } = {}
) {
  const auth = {
    username,
    signature:
      options.signature ??
      createHmac('sha256', 'fixture-admin-secret')
        .update(username)
        .digest('hex'),
    role: options.role,
  };
  return new NextRequest('https://tv.example/api/admin/reset', {
    method: options.method || 'POST',
    headers: {
      cookie: 'auth=' + encodeURIComponent(JSON.stringify(auth)),
      origin: options.origin || 'https://tv.example',
      'Content-Type': 'application/json',
    },
    body:
      options.method === 'GET'
        ? undefined
        : JSON.stringify(options.body ?? { expectedRevision: 8 }),
  });
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'upstash';
  process.env.PASSWORD = 'fixture-admin-secret';
  process.env.USERNAME = 'owner';
  jest.clearAllMocks();
  (getConfigFresh as jest.Mock).mockResolvedValue(currentConfig());
  (resetConfig as jest.Mock).mockResolvedValue({ schemaRevision: 9 });
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
  delete process.env.PASSWORD;
  delete process.env.USERNAME;
});

it('rechecks current permissions and bans despite an already valid signed cookie', async () => {
  expect((await requireAdmin(request())).role).toBe('admin');
  (getConfigFresh as jest.Mock).mockResolvedValue({
    ...currentConfig(),
    UserConfig: {
      Users: [{ username: 'manager', role: 'admin', banned: true }],
    },
  });
  await expect(requireAdmin(request())).rejects.toMatchObject({ status: 403 });
  (getConfigFresh as jest.Mock).mockResolvedValue({
    ...currentConfig(),
    UserConfig: { Users: [{ username: 'manager', role: 'user' }] },
  });
  await expect(
    requireAdmin(request('manager', { role: 'owner' }))
  ).rejects.toMatchObject({ status: 403 });
  expect(getConfigFresh).toHaveBeenCalledTimes(3);
});

it('rejects a forged signature before reading private configuration', async () => {
  await expect(
    requireAdmin(request('owner', { signature: 'a'.repeat(64) }))
  ).rejects.toMatchObject({ status: 401 });
  expect(getConfigFresh).not.toHaveBeenCalled();
});

it.each(['https://evil.example', 'https://sibling.tv.example', 'null'])(
  'blocks a cookie-authenticated write originating from %s',
  async (origin) => {
    await expect(
      requireAdmin(request('owner', { origin }), { write: true })
    ).rejects.toMatchObject({ status: 403 });
    expect(getConfigFresh).not.toHaveBeenCalled();
  }
);

it('allows a browser same-origin request and refuses originless or same-site writes', () => {
  expect(() => requireSameOrigin(request())).not.toThrow();
  expect(() =>
    requireSameOrigin(
      new NextRequest('https://tv.example/api/admin/site', { method: 'POST' })
    )
  ).toThrow();
  expect(() =>
    requireSameOrigin(
      new NextRequest('https://tv.example/api/admin/site', {
        method: 'POST',
        headers: {
          'sec-fetch-site': 'same-site',
          origin: 'https://tv.example',
        },
      })
    )
  ).toThrow();
});

it('never resets on GET; POST requires owner, matching revision and same origin', async () => {
  expect(resetGet().status).toBe(405);
  expect(resetConfig).not.toHaveBeenCalled();
  expect((await resetPost(request())).status).toBe(403);
  expect(
    (await resetPost(request('owner', { body: { expectedRevision: 7 } })))
      .status
  ).toBe(409);
  expect(resetConfig).not.toHaveBeenCalled();
  const response = await resetPost(request('owner'));
  expect(response.status).toBe(200);
  expect(resetConfig).toHaveBeenCalledWith({
    expectedRevision: 8,
    signal: expect.anything(),
  });
  expect(await response.json()).toEqual({ ok: true, schemaRevision: 9 });
});
