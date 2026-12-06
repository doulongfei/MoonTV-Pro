/** @jest-environment node */
import { NextRequest } from 'next/server';

import { db, getStorage } from '@/lib/db';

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
jest.mock('@/lib/auth', () => ({
  getAuthInfoFromCookie: () => ({ username: 'fixture-admin' }),
}));
jest.mock('@/lib/config', () => ({
  getConfig: async () => ({
    UserConfig: {
      AllowRegister: true,
      Users: [{ username: 'fixture-admin', role: 'admin' }],
    },
  }),
  invalidateConfigCache: jest.fn(),
}));
jest.mock('@/lib/db', () => ({
  db: {
    registerUser: jest.fn(),
    verifyUser: jest.fn(),
    checkUserExist: jest.fn(),
    saveAdminConfig: jest.fn(),
  },
  getStorage: jest.fn(() => ({ registerUser: jest.fn() })),
}));

describe('all account creation and login entry points validate usernames', () => {
  const originalStorage = process.env.NEXT_PUBLIC_STORAGE_TYPE;
  let register: typeof import('../route').POST;
  let login: typeof import('../../login/route').POST;
  let admin: typeof import('../../admin/user/route').POST;

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'redis';
    register = (await import('../route')).POST;
    login = (await import('../../login/route')).POST;
    admin = (await import('../../admin/user/route')).POST;
  });
  afterAll(() => {
    if (originalStorage === undefined)
      delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
    else process.env.NEXT_PUBLIC_STORAGE_TYPE = originalStorage;
  });
  beforeEach(() => jest.clearAllMocks());

  it.each(['*', 'a?ice', 'a:b', 'a\\b'])(
    'rejects %j in registration, login and administrator creation',
    async (username) => {
      const request = (body: unknown) =>
        new NextRequest('https://tv.example/api/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      expect(
        (await register(request({ username, password: 'fixture' }))).status
      ).toBe(400);
      expect(
        (await login(request({ username, password: 'fixture' }))).status
      ).toBe(400);
      expect(
        (
          await admin(
            request({
              action: 'add',
              targetUsername: username,
              targetPassword: 'fixture',
            })
          )
        ).status
      ).toBe(400);
      expect(db.registerUser).not.toHaveBeenCalled();
      expect(db.verifyUser).not.toHaveBeenCalled();
      const storage = (getStorage as jest.Mock).mock.results[0]?.value;
      expect(storage.registerUser).not.toHaveBeenCalled();
    }
  );
});
