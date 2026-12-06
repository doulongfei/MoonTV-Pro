import { NextRequest, NextResponse } from 'next/server';

import { adminErrorResponse, requireAdmin } from '@/lib/admin-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Old tabs must refresh instead of writing a stale, unrelated AdminConfig snapshot. */
async function retired(request: NextRequest) {
  try {
    await requireAdmin(request, { write: request.method !== 'GET' });
    return NextResponse.json(
      {
        error: '视频源管理已升级，请刷新管理页面后重试',
        code: 'SOURCE_MANAGER_UPGRADED',
      },
      { status: 410, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
export const GET = retired;
export const POST = retired;
