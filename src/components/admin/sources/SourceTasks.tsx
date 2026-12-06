'use client';

import { Loader2 } from 'lucide-react';

import type { SourceJob } from '@/lib/sources/types';

import { buttonClass, checkedTime } from './SourcePanel';

export function sourceJobText(job: SourceJob): string {
  const passed = job.results.filter(
    (result) => result.status === 'passed'
  ).length;
  const failed = job.results.filter(
    (result) => result.status === 'failed'
  ).length;
  const skipped = job.results.filter(
    (result) => result.status === 'skipped'
  ).length;
  const remaining = Math.max(0, job.total - job.completed);
  const progress = `已处理 ${job.completed} / ${job.total} 项，剩余 ${remaining} 项`;
  const results = `通过 ${passed} 项，异常 ${failed} 项${
    skipped ? `，跳过 ${skipped} 项` : ''
  }`;
  if (
    job.cancelRequested &&
    (job.state === 'running' || job.state === 'queued')
  ) {
    return `正在停止，不再开始新的检查。${progress}；${results}。`;
  }
  if (job.state === 'queued') {
    return `已安排检查，${progress}；${results}。结果会保存在这里。`;
  }
  if (job.state === 'running') {
    return `正在${
      job.type === 'discover' ? '检查更新' : '检查接口'
    }，${progress}；${results}。`;
  }
  if (job.state === 'cancelled') {
    return `已停止，${progress}；${results}。已有结果已保留。`;
  }
  if (job.completed >= job.total && job.total > 0) {
    return `${skipped ? '本轮检查已结束' : '检查已完成'}，共 ${
      job.total
    } 项：${results}。`;
  }
  return `本轮检查未全部完成，${progress}；${results}。已有结果已保留。`;
}

export function SourceTasks({
  jobs,
  busy,
  onCommand,
}: {
  jobs: SourceJob[];
  busy: boolean;
  onCommand: (jobId: string, command: 'cancel' | 'retry') => void;
}) {
  if (!jobs.length) return null;
  const recent = [...jobs]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 8);
  const current =
    recent.find((job) => job.state === 'queued' || job.state === 'running') ??
    recent[0];
  const active = current.state === 'queued' || current.state === 'running';
  return (
    <section
      aria-label='维护任务'
      className='border-y border-gray-200 py-3 dark:border-gray-700'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p role='status' className='flex items-center gap-2 text-sm'>
          {active && (
            <Loader2 size={16} className='animate-spin' aria-hidden='true' />
          )}
          {sourceJobText(current)}
        </p>
        {active && (
          <button
            type='button'
            className={buttonClass}
            disabled={busy || current.cancelRequested}
            onClick={() => onCommand(current.id, 'cancel')}
          >
            {current.cancelRequested ? '正在停止…' : '停止本次检查'}
          </button>
        )}
      </div>
      {current.message && (
        <p className='mt-1 text-sm text-gray-600 dark:text-gray-400'>
          {current.message}
        </p>
      )}
      <details className='mt-1 text-sm'>
        <summary className='cursor-pointer rounded py-2 text-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 dark:text-gray-400'>
          查看任务明细与近期记录
        </summary>
        <ol className='divide-y divide-gray-200 dark:divide-gray-700'>
          {recent.map((job) => {
            const running = job.state === 'queued' || job.state === 'running';
            const unfinished =
              job.state === 'partial' ||
              job.state === 'failed' ||
              job.state === 'cancelled';
            return (
              <li key={job.id} className='space-y-2 py-3'>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div>
                    <p className='font-medium'>{sourceJobText(job)}</p>
                    <p className='text-xs text-gray-500 dark:text-gray-400'>
                      {job.type === 'discover' ? '发现更新' : '接口检查'} ·{' '}
                      {checkedTime(job.createdAt)}
                    </p>
                  </div>
                  {unfinished && (
                    <button
                      type='button'
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => onCommand(job.id, 'retry')}
                      aria-label={`重试${checkedTime(job.createdAt)}的未完成项`}
                    >
                      重试未完成项
                    </button>
                  )}
                  {running && job.id !== current.id && (
                    <button
                      type='button'
                      className={buttonClass}
                      disabled={busy || job.cancelRequested}
                      onClick={() => onCommand(job.id, 'cancel')}
                    >
                      停止检查
                    </button>
                  )}
                </div>
                {job.message && (
                  <p className='text-gray-600 dark:text-gray-400'>
                    {job.message}
                  </p>
                )}
                {job.results.length > 0 && (
                  <ul className='space-y-1'>
                    {job.results.map((result, index) => (
                      <li
                        key={`${result.targetId}-${index}`}
                        className='break-words'
                      >
                        <span className='font-medium'>
                          {job.targets.find(
                            (target) => target.id === result.targetId
                          )?.label ?? '来源'}
                        </span>
                        ：{result.message}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      </details>
    </section>
  );
}
