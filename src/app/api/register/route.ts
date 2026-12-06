/* eslint-disable no-console,@typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';

import {
  adminErrorResponse,
  AdminRequestError,
  requireSameOrigin,
} from '@/lib/admin-auth';
import {
  ConfigConflictError,
  getConfigFresh,
  updateAdminConfig,
} from '@/lib/config';
import { isValidUsername, USERNAME_ERROR } from '@/lib/username';

// export const runtime = 'edge';

// 读取存储类型环境变量，默认 localstorage
const STORAGE_TYPE =
  (process.env.NEXT_PUBLIC_STORAGE_TYPE as
    | 'localstorage'
    | 'redis'
    | 'd1'
    | undefined) || 'localstorage';

// 生成签名
async function generateSignature(
  data: string,
  secret: string
): Promise<string> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const messageData = encoder.encode(data);

  // 导入密钥
  const key = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  // 生成签名
  const signature = await crypto.subtle.sign('HMAC', key, messageData);

  // 转换为十六进制字符串
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// 生成认证Cookie（带签名）
async function generateAuthCookie(username: string): Promise<string> {
  const authData: any = {
    username,
    timestamp: Date.now(),
  };

  // 使用process.env.PASSWORD作为签名密钥，而不是用户密码
  const signingKey = process.env.PASSWORD || '';
  const signature = await generateSignature(username, signingKey);
  authData.signature = signature;

  return encodeURIComponent(JSON.stringify(authData));
}

export async function POST(req: NextRequest) {
  try {
    // localstorage 模式下不支持注册
    if (STORAGE_TYPE === 'localstorage') {
      return NextResponse.json(
        { error: '当前模式不支持注册' },
        { status: 400 }
      );
    }

    requireSameOrigin(req);
    if (!process.env.PASSWORD)
      throw new AdminRequestError(503, '账户认证尚未配置');

    const { username, password } = await req.json();

    if (!isValidUsername(username)) {
      return NextResponse.json({ error: USERNAME_ERROR }, { status: 400 });
    }
    if (!password || typeof password !== 'string' || password.length > 4096) {
      return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
    }

    // 检查是否和管理员重复
    if (username === process.env.USERNAME) {
      return NextResponse.json({ error: '用户已存在' }, { status: 400 });
    }

    try {
      // A registration changes credentials and the user list atomically. Retry
      // only a revision conflict, rechecking the registration policy each time.
      for (let attempt = 0; attempt < 3; attempt++) {
        const config = await getConfigFresh(req.signal);
        if (!config.UserConfig.AllowRegister)
          throw new AdminRequestError(403, '当前未开放注册');
        if (config.UserConfig.Users.some((user) => user.username === username))
          throw new AdminRequestError(409, '用户已存在');
        try {
          await updateAdminConfig(
            (draft) => {
              draft.UserConfig.Users.push({ username, role: 'user' });
            },
            {
              expectedRevision: config.schemaRevision ?? 0,
              signal: req.signal,
              account: { action: 'create', username, password },
            }
          );
          break;
        } catch (error) {
          if (!(error instanceof ConfigConflictError) || attempt === 2)
            throw error;
        }
      }

      // 注册成功，设置认证cookie
      const response = NextResponse.json({ ok: true });
      const cookieValue = await generateAuthCookie(username);
      const expires = new Date();
      expires.setDate(expires.getDate() + 7); // 7天过期

      response.cookies.set('auth', cookieValue, {
        path: '/',
        expires,
        sameSite: 'lax', // 改为 lax 以支持 PWA
        httpOnly: false, // PWA 需要客户端可访问
        secure: false, // 根据协议自动设置
      });

      return response;
    } catch (err) {
      return adminErrorResponse(err, '注册失败，请重试');
    }
  } catch (error) {
    return adminErrorResponse(error, '注册失败，请重试');
  }
}
