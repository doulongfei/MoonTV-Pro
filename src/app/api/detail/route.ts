import { NextResponse } from 'next/server';

import { getDetailApiSite } from '@/lib/config';
import { getDetailFromApi } from '@/lib/downstream';
import { createRequestScope } from '@/lib/request-control';
import { sourceCacheScope } from '@/lib/search-service';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const sourceCode = searchParams.get('source');

  if (!id || !sourceCode) {
    return NextResponse.json(
      { error: '缺少必要参数' },
      { status: 400, headers }
    );
  }

  if (!/^[\w-]+$/.test(id)) {
    return NextResponse.json(
      { error: '无效的视频ID格式' },
      { status: 400, headers }
    );
  }

  const scope = createRequestScope(request.signal, 12000);
  try {
    // Management intent is resolved before reading retained metadata. An archived
    // source must not be revived by a previously cached or signed detail URL.
    const { site: apiSite, state } = await getDetailApiSite(
      sourceCode,
      scope.signal
    );
    if (state === 'archived') {
      return NextResponse.json(
        {
          code: 'SOURCE_ARCHIVED',
          source_state: state,
          error: '这条线路已归档。当前进度已保留，请选择其他线路。',
        },
        { status: 410, headers }
      );
    }
    if (!apiSite) {
      return NextResponse.json(
        {
          code: 'SOURCE_MISSING',
          error: '这条线路已不再提供详情。观看记录仍保留，请选择其他线路。',
        },
        { status: 404, headers }
      );
    }

    const result = await getDetailFromApi(apiSite, id, {
      signal: scope.signal,
      cacheScope: sourceCacheScope([apiSite]),
      fresh: searchParams.get('fresh') === '1',
    });

    return NextResponse.json({ ...result, source_state: state }, { headers });
  } catch (error) {
    return NextResponse.json(
      {
        error: request.signal.aborted
          ? '请求已取消'
          : '获取视频详情失败，请稍后重试或切换来源',
      },
      {
        status: request.signal.aborted
          ? 499
          : (error as Error).name === 'TimeoutError'
          ? 504
          : 502,
        headers,
      }
    );
  } finally {
    scope.dispose();
  }
}
