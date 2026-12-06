import { NextRequest, NextResponse } from 'next/server';

import { adminErrorResponse, requireAdmin } from '@/lib/admin-auth';

export async function GET(request: NextRequest) {
  try {
    const context = await requireAdmin(request);
    return NextResponse.json(
      { Role: context.role, Config: context.config },
      {
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error) {
    return adminErrorResponse(error, '获取管理员配置失败');
  }
}
