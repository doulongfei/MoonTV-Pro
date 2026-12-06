import { NextRequest, NextResponse } from 'next/server';

import {
  adminErrorResponse,
  AdminRequestError,
  expectedAdminRevision,
  requireAdmin,
} from '@/lib/admin-auth';
import { updateAdminConfig } from '@/lib/config';

export async function POST(request: NextRequest) {
  try {
    const context = await requireAdmin(request, { write: true });
    const body = await request.json();
    const {
      SiteName,
      Announcement,
      SearchDownstreamMaxPage,
      SiteInterfaceCacheTime,
      ImageProxy,
      SearchConcurrencyLimit,
    } = body;
    if (
      typeof SiteName !== 'string' ||
      SiteName.trim().length === 0 ||
      SiteName.length > 200 ||
      typeof Announcement !== 'string' ||
      Announcement.length > 20_000 ||
      !Number.isSafeInteger(SearchDownstreamMaxPage) ||
      SearchDownstreamMaxPage < 1 ||
      SearchDownstreamMaxPage > 100 ||
      !Number.isSafeInteger(SiteInterfaceCacheTime) ||
      SiteInterfaceCacheTime < 0 ||
      SiteInterfaceCacheTime > 604_800 ||
      typeof ImageProxy !== 'string' ||
      ImageProxy.length > 4096 ||
      (SearchConcurrencyLimit !== undefined &&
        (!Number.isSafeInteger(SearchConcurrencyLimit) ||
          SearchConcurrencyLimit < 1 ||
          SearchConcurrencyLimit > 32))
    )
      throw new AdminRequestError(400, '参数格式错误');
    const config = await updateAdminConfig(
      (draft) => {
        draft.SiteConfig = {
          ...draft.SiteConfig,
          SiteName: SiteName.trim(),
          Announcement,
          SearchDownstreamMaxPage,
          SiteInterfaceCacheTime,
          ImageProxy,
          ...(SearchConcurrencyLimit !== undefined
            ? { SearchConcurrencyLimit }
            : {}),
        };
      },
      {
        expectedRevision: expectedAdminRevision(
          body.expectedRevision,
          context.config
        ),
        signal: request.signal,
      }
    );
    return NextResponse.json(
      { ok: true, schemaRevision: config.schemaRevision },
      {
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error) {
    return adminErrorResponse(error, '更新站点配置失败');
  }
}
