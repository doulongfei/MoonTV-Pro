import { NextRequest, NextResponse } from 'next/server';

import { adminErrorResponse, requireCron } from '@/lib/admin-auth';
import { db } from '@/lib/db';
import { fetchVideoDetail } from '@/lib/fetchVideoDetail';
import {
  awaitWithSignal,
  createRequestScope,
  throwIfAborted,
} from '@/lib/request-control';
import type { SearchResult } from '@/lib/types';

export const maxDuration = 60;

interface RefreshSummary {
  processed: number;
  updated: number;
  skipped: number;
  errors: number;
  partial: boolean;
}

/** The scheduler receives the actual result. Nothing is detached after returning a response. */
export async function GET(request: NextRequest) {
  try {
    requireCron(request);
    const scope = createRequestScope(request.signal, 55_000);
    const summary: RefreshSummary = {
      processed: 0,
      updated: 0,
      skipped: 0,
      errors: 0,
      partial: false,
    };
    try {
      if (
        (process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage') !==
        'localstorage'
      ) {
        await refreshRecordAndFavorites(scope.signal, summary);
      }
    } catch (error) {
      if (scope.signal.aborted) summary.partial = true;
      else throw error;
    } finally {
      scope.dispose();
    }
    if (summary.errors) summary.partial = true;
    return NextResponse.json(
      {
        success: !summary.partial && summary.errors === 0,
        state: summary.partial || summary.errors ? 'partial' : 'completed',
        ...summary,
        timestamp: new Date().toISOString(),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return adminErrorResponse(error, '刷新观看记录和收藏失败');
  }
}

async function refreshRecordAndFavorites(
  signal: AbortSignal,
  summary: RefreshSummary
) {
  const users = await awaitWithSignal(db.getAllUsers(), signal);
  if (process.env.USERNAME && !users.includes(process.env.USERNAME))
    users.push(process.env.USERNAME);
  const details = new Map<string, Promise<SearchResult>>();
  const getDetail = (source: string, id: string) => {
    const key = source + '+' + id;
    let pending = details.get(key);
    if (!pending) {
      pending = fetchVideoDetail({ source, id, signal });
      details.set(key, pending);
    }
    return awaitWithSignal(pending, signal);
  };
  for (const user of users) {
    throwIfAborted(signal);
    const records = await awaitWithSignal(db.getAllPlayRecords(user), signal);
    for (const [key, record] of Object.entries(records)) {
      if (summary.processed >= 500) {
        summary.partial = true;
        return;
      }
      throwIfAborted(signal);
      summary.processed++;
      const [source, id, ...extra] = key.split('+');
      if (!source || !id || extra.length) {
        summary.skipped++;
        continue;
      }
      try {
        const detail = await getDetail(source, id);
        const count = detail.episodes.length;
        if (!count || count === record.total_episodes) {
          summary.skipped++;
          continue;
        }
        throwIfAborted(signal);
        const result = await awaitWithSignal(
          db.compareAndSetPlayRecord(
            user,
            source,
            id,
            {
              ...record,
              title: detail.title || record.title,
              cover: detail.poster || record.cover,
              year: detail.year || record.year,
              total_episodes: count,
            },
            { expectedRevision: record.revision ?? 0 }
          ),
          signal
        );
        if (result.applied) summary.updated++;
        else summary.skipped++;
      } catch (error) {
        throwIfAborted(signal);
        summary.errors++;
      }
    }
    const favorites = await awaitWithSignal(db.getAllFavorites(user), signal);
    for (const [key, favorite] of Object.entries(favorites)) {
      if (summary.processed >= 500) {
        summary.partial = true;
        return;
      }
      throwIfAborted(signal);
      summary.processed++;
      const [source, id, ...extra] = key.split('+');
      if (!source || !id || extra.length) {
        summary.skipped++;
        continue;
      }
      try {
        const detail = await getDetail(source, id);
        const count = detail.episodes.length;
        if (!count || count === favorite.total_episodes) {
          summary.skipped++;
          continue;
        }
        throwIfAborted(signal);
        const updated = await awaitWithSignal(
          db.refreshFavoriteIfUnchanged(user, source, id, favorite, {
            ...favorite,
            title: detail.title || favorite.title,
            cover: detail.poster || favorite.cover,
            year: detail.year || favorite.year,
            total_episodes: count,
          }),
          signal
        );
        if (updated) summary.updated++;
        else summary.skipped++;
      } catch (error) {
        throwIfAborted(signal);
        summary.errors++;
      }
    }
  }
}
