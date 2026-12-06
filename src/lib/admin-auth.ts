import { createHmac, timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

import type { AdminConfig } from './admin.types';
import { AccountConflictError } from './atomic-document';
import { getAuthInfoFromCookie } from './auth';
import { ConfigConflictError, getConfigFresh } from './config';

export class AdminRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = 'ADMIN_REQUEST_FAILED'
  ) {
    super(message);
  }
}

/** Cookies are credentials, not CSRF protection. A sibling origin is not the same origin. */
export function requireSameOrigin(request: NextRequest): void {
  const site = request.headers.get('sec-fetch-site');
  if (site === 'cross-site' || site === 'same-site') {
    throw new AdminRequestError(
      403,
      '仅允许同源管理操作',
      'CROSS_ORIGIN_WRITE'
    );
  }
  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');
  const expected = new URL(request.url).origin;
  let actual: string | undefined;
  try {
    if (origin) actual = new URL(origin).origin;
    else if (referer) actual = new URL(referer).origin;
  } catch {
    throw new AdminRequestError(403, '无效的请求来源', 'CROSS_ORIGIN_WRITE');
  }
  if (
    (actual && actual === expected) ||
    (!origin && !referer && site === 'same-origin')
  )
    return;
  throw new AdminRequestError(403, '仅允许同源管理操作', 'CROSS_ORIGIN_WRITE');
}

export interface AdminContext {
  username: string;
  role: 'owner' | 'admin';
  config: AdminConfig;
}

/** Verify the signed identity and fetch current permissions independently of cached viewing config. */
export async function requireAdmin(
  request: NextRequest,
  options: {
    write?: boolean;
    ownerOnly?: boolean;
  } = {}
): Promise<AdminContext> {
  if (
    (process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage') === 'localstorage'
  ) {
    throw new AdminRequestError(400, '不支持本地存储进行管理员配置');
  }
  if (options.write) requireSameOrigin(request);
  const auth = getAuthInfoFromCookie(request);
  const secret = process.env.PASSWORD;
  if (!secret) throw new AdminRequestError(503, '管理员认证尚未配置');
  if (
    typeof auth?.username !== 'string' ||
    typeof auth.signature !== 'string' ||
    !/^[a-fA-F0-9]{64}$/.test(auth.signature)
  ) {
    throw new AdminRequestError(401, '请先登录', 'UNAUTHORIZED');
  }
  const expected = createHmac('sha256', secret).update(auth.username).digest();
  if (!timingSafeEqual(expected, Buffer.from(auth.signature, 'hex'))) {
    throw new AdminRequestError(401, '登录状态无效', 'UNAUTHORIZED');
  }
  const config = await getConfigFresh(request.signal);
  const user = config.UserConfig.Users.find(
    (entry) => entry.username === auth.username
  );
  if (user?.banned)
    throw new AdminRequestError(403, '该账户已被停用', 'FORBIDDEN');
  const role =
    auth.username === process.env.USERNAME
      ? 'owner'
      : user?.role === 'admin'
      ? 'admin'
      : undefined;
  if (
    (role !== 'owner' && role !== 'admin') ||
    (options.ownerOnly && role !== 'owner')
  ) {
    throw new AdminRequestError(403, '权限不足', 'FORBIDDEN');
  }
  return { username: auth.username, role, config };
}

export function expectedAdminRevision(
  value: unknown,
  config: AdminConfig
): number {
  if (value === undefined) return config.schemaRevision ?? 0;
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new AdminRequestError(400, '配置版本格式错误');
  }
  if (value !== (config.schemaRevision ?? 0)) {
    throw new ConfigConflictError(config.schemaRevision ?? 0);
  }
  return Number(value);
}

export function requireCron(request: NextRequest): void {
  const secret = process.env.CRON_SECRET;
  if (!secret)
    throw new AdminRequestError(
      503,
      '定时任务认证尚未配置',
      'CRON_NOT_CONFIGURED'
    );
  const supplied = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    throw new AdminRequestError(401, '定时任务认证失败', 'UNAUTHORIZED');
  }
}

/** Never return storage internals, credentials or upstream exception bodies to the client. */
export function adminErrorResponse(error: unknown, fallback = '管理操作失败') {
  if (error instanceof AccountConflictError) {
    return NextResponse.json(
      { error: error.message },
      {
        status: error.reason === 'exists' ? 409 : 404,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }
  const known =
    error instanceof AdminRequestError || error instanceof ConfigConflictError;
  return NextResponse.json(
    {
      error: known ? error.message : fallback,
      ...(known ? { code: error.code } : {}),
      ...(error instanceof ConfigConflictError
        ? { schemaRevision: error.latestRevision }
        : {}),
    },
    {
      status: known ? error.status : error instanceof SyntaxError ? 400 : 500,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}
