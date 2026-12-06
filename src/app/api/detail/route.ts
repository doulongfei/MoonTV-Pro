import { NextResponse } from 'next/server';

import { getAvailableApiSites } from '@/lib/config';
import { getDetailFromApi } from '@/lib/downstream';
import { createRequestScope } from '@/lib/request-control';
import { sourceCacheScope } from '@/lib/search-service';

// export const runtime = 'edge';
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
    const apiSites = await getAvailableApiSites(scope.signal);
    const apiSite = apiSites.find((site) => site.key === sourceCode);

    if (!apiSite) {
      return NextResponse.json(
        { error: '无效的API来源' },
        { status: 400, headers }
      );
    }

    const result = await getDetailFromApi(apiSite, id, {
      signal: scope.signal,
      cacheScope: sourceCacheScope(apiSites),
      fresh: searchParams.get('fresh') === '1',
    });

    return NextResponse.json(result, { headers });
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
