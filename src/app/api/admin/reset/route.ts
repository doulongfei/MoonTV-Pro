import { NextRequest, NextResponse } from 'next/server';

import {
  adminErrorResponse,
  expectedAdminRevision,
  requireAdmin,
} from '@/lib/admin-auth';
import { resetConfig } from '@/lib/config';

/** A navigation, prefetch or cross-site GET must never perform a reset. */
export function GET() {
  return NextResponse.json(
    { error: '请使用 POST 重置站点设置' },
    {
      status: 405,
      headers: { Allow: 'POST', 'Cache-Control': 'no-store' },
    }
  );
}

export async function POST(request: NextRequest) {
  try {
    const context = await requireAdmin(request, {
      write: true,
      ownerOnly: true,
    });
    const body = await request.json();
    const config = await resetConfig({
      expectedRevision: expectedAdminRevision(
        body.expectedRevision,
        context.config
      ),
      signal: request.signal,
    });
    return NextResponse.json(
      { ok: true, schemaRevision: config.schemaRevision },
      {
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error) {
    return adminErrorResponse(error, '重置站点设置失败');
  }
}
