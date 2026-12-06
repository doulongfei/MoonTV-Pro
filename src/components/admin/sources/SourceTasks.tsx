'use client';

import { Loader2 } from 'lucide-react';

import type { SourceJob } from '@/lib/sources/types';

import { buttonClass, checkedTime } from './SourcePanel';

export function sourceJobText(job: SourceJob): string {
  if (
    job.cancelRequested &&
    (job.state === 'running' || job.state === 'queued')
  ) {
    return '正在停止，不再开始新的检查。';
  }
  if (job.state === 'queued') return '已安排检查，结果会保存在这里。';
  if (job.state === 'running') {
    return `正在${job.type === 'discover' ? '检查更新' : '检查接口'} ${
      job.completed
    } / ${job.total} 项。`;
  }
  if (job.state === 'cancelled') {
    return `已停止，保留 ${job.results.length} 项结果，${Math.max(
      0,
      job.total - job.completed
    )} 项尚未检查。`;
  }
  if (job.state === 'partial') return '部分检查已完成，已有结果已保留。';
  if (job.state === 'failed') return '本次检查未完成，已有结果已保留。';
  return `检查已完成，共 ${job.completed} 项。`;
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
