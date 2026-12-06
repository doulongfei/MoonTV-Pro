import { NextRequest, NextResponse } from 'next/server';

import { adminErrorResponse, requireCron } from '@/lib/admin-auth';
import { scheduleSourceMaintenance } from '@/lib/sources/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  try {
    requireCron(request);
    const catalog = await scheduleSourceMaintenance();
    return NextResponse.json(
      {
        accepted: true,
        lastScheduledAt: catalog.lastScheduledAt,
        jobs: catalog.jobs.slice(-10).map((job) => ({
          id: job.id,
          state: job.state,
          total: job.total,
          completed: job.completed,
          failed: job.results.filter((result) => result.status === 'failed')
            .length,
        })),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return adminErrorResponse(error, '每日维护未完成，已保存进度，可重试');
  }
}
