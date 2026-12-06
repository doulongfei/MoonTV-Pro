/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  parsePlayRecordKey,
  parsePlayRecordWrite,
} from '@/lib/play-record-validation';
import { isValidUsername } from '@/lib/username';

const headers = { 'Cache-Control': 'private, no-store' };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers });
}

async function bounded<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('观看记录请求超时')), 6000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// export const runtime = 'edge';

export async function GET(request: NextRequest) {
  try {
    // 从 cookie 获取用户信息
    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !isValidUsername(authInfo.username)) {
      return json({ error: 'Unauthorized' }, 401);
    }
    const key = new URL(request.url).searchParams.get('key');
    if (key !== null) {
      const parts = parsePlayRecordKey(key);
      if (!parts) return json({ error: 'Invalid key format' }, 400);
      const record = await bounded(
        db.getPlayRecord(authInfo.username, ...parts)
      );
      return json({ record, revision: record?.revision || 0 });
    }
    const records = await bounded(db.getAllPlayRecords(authInfo.username));
    return json(records);
  } catch (err) {
    console.error('获取播放记录失败', err);
    return json({ error: '观看记录暂时不可用，请重试' }, 503);
  }
}

export async function POST(request: NextRequest) {
  try {
    // 从 cookie 获取用户信息
    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !isValidUsername(authInfo.username)) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const write = parsePlayRecordWrite(await request.json());
    if (!write) return json({ error: 'Invalid record data' }, 400);
    const [source, id] = write.key.split('+');
    const result = await bounded(
      db.compareAndSetPlayRecord(
        authInfo.username,
        source,
        id,
        write.record,
        write.condition
      )
    );
    return result.applied
      ? json({ success: true, record: result.record })
      : json(
          {
            error: '其他页面已更新观看记录，旧快照未覆盖新记录',
            record: result.record,
            conflict: result.conflict,
          },
          409
        );
  } catch (err) {
    console.error('保存播放记录失败', err);
    return json({ error: '观看记录同步暂时不可用' }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    // 从 cookie 获取用户信息
    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !isValidUsername(authInfo.username)) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const username = authInfo.username;
    const { searchParams } = new URL(request.url);
    const key = searchParams.get('key');

    if (key) {
      // 如果提供了 key，删除单条播放记录
      const parts = parsePlayRecordKey(key);
      if (!parts) return json({ error: 'Invalid key format' }, 400);
      await bounded(db.deletePlayRecord(username, ...parts));
    } else {
      // 未提供 key，则清空全部播放记录
      // 目前 DbManager 没有对应方法，这里直接遍历删除
      const all = await bounded(db.getAllPlayRecords(username));
      await bounded(
        Promise.all(
          Object.keys(all).map(async (k) => {
            const [s, i] = k.split('+');
            if (s && i) await db.deletePlayRecord(username, s, i);
          })
        )
      );
    }

    return json({ success: true });
  } catch (err) {
    console.error('删除播放记录失败', err);
    return json({ error: '删除观看记录失败，请重试' }, 503);
  }
}
