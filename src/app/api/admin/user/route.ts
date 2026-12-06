import { NextRequest, NextResponse } from 'next/server';

import {
  adminErrorResponse,
  AdminRequestError,
  expectedAdminRevision,
  requireAdmin,
} from '@/lib/admin-auth';
import { updateAdminConfig } from '@/lib/config';
import type { AdminAccountChange } from '@/lib/types';
import { isValidUsername, USERNAME_ERROR } from '@/lib/username';

const ACTIONS = [
  'add',
  'ban',
  'unban',
  'setAdmin',
  'cancelAdmin',
  'setAllowRegister',
  'changePassword',
  'deleteUser',
] as const;

export async function POST(request: NextRequest) {
  try {
    const context = await requireAdmin(request, { write: true });
    const body = await request.json();
    const { action, targetUsername, targetPassword, allowRegister } = body;
    if (!ACTIONS.includes(action))
      throw new AdminRequestError(400, '参数格式错误');
    if (action !== 'setAllowRegister' && !isValidUsername(targetUsername))
      throw new AdminRequestError(400, USERNAME_ERROR);
    const revision = expectedAdminRevision(
      body.expectedRevision,
      context.config
    );
    const target = context.config.UserConfig.Users.find(
      (entry) => entry.username === targetUsername
    );
    if (
      (targetUsername && targetUsername === process.env.USERNAME) ||
      target?.role === 'owner'
    ) {
      throw new AdminRequestError(403, '无法操作站长账户');
    }
    if (context.username === targetUsername && action !== 'changePassword') {
      throw new AdminRequestError(400, '无法对自己进行此操作');
    }
    if (action !== 'add' && action !== 'setAllowRegister' && !target) {
      throw new AdminRequestError(404, '目标用户不存在');
    }
    if (
      (action === 'setAdmin' ||
        action === 'cancelAdmin' ||
        (target?.role === 'admin' && targetUsername !== context.username)) &&
      context.role !== 'owner'
    ) {
      throw new AdminRequestError(403, '仅站长可操作其他管理员');
    }

    let account: AdminAccountChange | undefined;
    if (action === 'add') {
      if (target) throw new AdminRequestError(409, '用户已存在');
      if (
        typeof targetPassword !== 'string' ||
        !targetPassword ||
        targetPassword.length > 4096
      )
        throw new AdminRequestError(400, '请输入有效密码');
      account = {
        action: 'create',
        username: targetUsername,
        password: targetPassword,
      };
    } else if (action === 'changePassword') {
      if (
        typeof targetPassword !== 'string' ||
        !targetPassword ||
        targetPassword.length > 4096
      )
        throw new AdminRequestError(400, '请输入有效密码');
      account = {
        action: 'password',
        username: targetUsername,
        password: targetPassword,
      };
    } else if (action === 'deleteUser') {
      account = { action: 'delete', username: targetUsername };
    } else if (
      action === 'setAllowRegister' &&
      typeof allowRegister !== 'boolean'
    ) {
      throw new AdminRequestError(400, '参数格式错误');
    }

    const config = await updateAdminConfig(
      (draft) => {
        const entry = draft.UserConfig.Users.find(
          (user) => user.username === targetUsername
        );
        switch (action) {
          case 'add':
            draft.UserConfig.Users.push({
              username: targetUsername,
              role: 'user',
            });
            break;
          case 'ban':
            if (entry) entry.banned = true;
            break;
          case 'unban':
            if (entry) entry.banned = false;
            break;
          case 'setAdmin':
            if (entry) entry.role = 'admin';
            break;
          case 'cancelAdmin':
            if (entry) entry.role = 'user';
            break;
          case 'setAllowRegister':
            draft.UserConfig.AllowRegister = allowRegister;
            break;
          case 'deleteUser':
            draft.UserConfig.Users = draft.UserConfig.Users.filter(
              (user) => user.username !== targetUsername
            );
            break;
        }
      },
      { expectedRevision: revision, signal: request.signal, account }
    );

    return NextResponse.json(
      { ok: true, schemaRevision: config.schemaRevision },
      {
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error) {
    return adminErrorResponse(error, '用户管理操作失败');
  }
}
