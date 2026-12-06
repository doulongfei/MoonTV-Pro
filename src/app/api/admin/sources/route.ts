import { NextRequest, NextResponse } from 'next/server';

import { adminErrorResponse, requireAdmin } from '@/lib/admin-auth';
import { submitSourceJob } from '@/lib/sources/jobs';
import { SourceRequestError } from '@/lib/sources/model';
import { getSourceCatalog } from '@/lib/sources/repository';
import { SourceFetchError } from '@/lib/sources/safe-fetch';
import { applySourceCommand, previewImport } from '@/lib/sources/service';
import type {
  SourceCatalog,
  SourceCommand,
  SourceManagerResponse,
} from '@/lib/sources/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function response(catalog: SourceCatalog, operationId?: string) {
  const operation = catalog.operations.find(
    (entry) => entry.id === operationId
  );
  const enabled =
    process.env.VERCEL === '1' && Boolean(process.env.CRON_SECRET);
  const data: SourceManagerResponse = {
    catalog,
    automation: {
      available: enabled,
      lastRunAt: catalog.lastScheduledAt,
      nextRunAt: enabled
        ? (() => {
            const next = new Date();
            next.setUTCHours(3, 0, 0, 0);
            if (next.getTime() <= Date.now())
              next.setUTCDate(next.getUTCDate() + 1);
            return next.getTime();
          })()
        : undefined,
      reason: enabled
        ? undefined
        : '当前环境未启用每日后台维护；已保存设置，部署后由 Vercel 调度执行',
    },
    operation,
    jobId: operation?.jobId,
    plan: operation?.planId
      ? catalog.plans.find((entry) => entry.id === operation.planId)
      : undefined,
  };
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}
function failure(error: unknown) {
  if (error instanceof SourceFetchError)
    return NextResponse.json(
      { error: error.message, code: error.code },
      {
        status: ['INVALID_URL', 'PRIVATE_ADDRESS'].includes(error.code)
          ? 400
          : 502,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  if (error instanceof SourceRequestError)
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } }
    );
  return adminErrorResponse(error, '来源管理暂时不可用，请稍后重试');
}
export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    return response(
      await getSourceCatalog(request.signal),
      request.nextUrl.searchParams.get('operationId') || undefined
    );
  } catch (error) {
    return failure(error);
  }
}
export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin(request, { write: true });
    const text = await request.text();
    if (Buffer.byteLength(text) > 600 * 1024)
      throw new SourceRequestError('请求过大，请分批导入');
    const command = JSON.parse(text) as SourceCommand;
    if (
      !command ||
      typeof command !== 'object' ||
      typeof command.action !== 'string'
    )
      throw new SourceRequestError('无效的来源管理请求');
    const catalog =
      command.action === 'preview'
        ? await previewImport(command, admin.username, request.signal)
        : ['check', 'discover', 'job'].includes(command.action)
        ? await submitSourceJob(command, admin.username)
        : await applySourceCommand(command, admin.username);
    return response(catalog, command.operationId);
  } catch (error) {
    return failure(error);
  }
}
