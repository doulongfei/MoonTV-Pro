'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import {
  groupWatchRecords,
  splitRecordKey,
  WatchGroup,
  watchStatus,
} from '@/lib/continue-watching';
import {
  getAllPlayRecords,
  getPlayRecordsSnapshot,
  PlayRecordPresentationUndo,
  subscribeToDataUpdates,
  undoPlayRecordPresentation,
  updatePlayRecordPresentation,
} from '@/lib/db.client';
import type { PlayRecord } from '@/lib/types';

import ScrollableRow from '@/components/ScrollableRow';
import VideoCard from '@/components/VideoCard';

interface ContinueWatchingProps {
  className?: string;
}

export default function ContinueWatching({ className }: ContinueWatchingProps) {
  const [records, setRecords] = useState<Record<string, PlayRecord>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [undo, setUndo] = useState<PlayRecordPresentationUndo[]>([]);
  const [message, setMessage] = useState('');
  const groups = useMemo(() => groupWatchRecords(records), [records]);

  useEffect(() => {
    let active = true;
    let version = 0;
    setLoadError('');
    setLoading(true);
    try {
      const cached = getPlayRecordsSnapshot();
      if (cached) {
        setRecords(cached);
        setLoading(false);
      }
    } catch {
      /* The fresh read below exposes a useful error. */
    }
    const unsubscribe = subscribeToDataUpdates<Record<string, PlayRecord>>(
      'playRecordsUpdated',
      (value) => {
        ++version;
        if (active) {
          setRecords(value);
          setLoading(false);
        }
      }
    );
    const startedVersion = version;
    void getAllPlayRecords({ fresh: true, strict: true })
      .then((value) => {
        if (active && version === startedVersion) setRecords(value);
      })
      .catch((error) => {
        if (active)
          setLoadError(
            error instanceof Error ? error.message : '观看记录暂时无法读取'
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [revision]);

  const changeGroup = async (
    group: WatchGroup,
    change: { completed?: boolean; hidden_from_continue?: boolean }
  ) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage('');
    try {
      const results = await Promise.allSettled(
        group.entries.map(({ key }) =>
          updatePlayRecordPresentation(key, change)
        )
      );
      const changed = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      );
      setUndo(changed);
      const failures = results.length - changed.length;
      if (!changed.length) {
        const rejected = results.find(
          (result): result is PromiseRejectedResult =>
            result.status === 'rejected'
        );
        throw new Error(
          rejected?.reason instanceof Error
            ? rejected.reason.message
            : '状态更新失败，请重试'
        );
      }
      setMessage(
        `${
          change.hidden_from_continue
            ? '已移出继续观看，各线路进度仍保留。'
            : change.completed
            ? '已标记看完现有集数，可随时更正。'
            : '已改为继续观看。'
        }${failures ? ` ${failures} 条线路未能更新，请重试。` : ''}`
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const undoLast = async () => {
    if (busyRef.current || !undo.length) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const results = await Promise.allSettled(
        undo.map(undoPlayRecordPresentation)
      );
      const failed = undo.filter(
        (_item, index) => results[index].status === 'rejected'
      );
      setUndo(failed);
      const restored = results.filter(
        (result) => result.status === 'fulfilled' && result.value
      ).length;
      const skipped = results.length - failed.length - restored;
      setMessage(
        `${restored ? '已撤销，最新播放进度未改变。' : ''}${
          skipped ? '记录已有新的状态，未覆盖后续操作。' : ''
        }${failed.length ? '部分记录暂时无法撤销，请重试。' : ''}`
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (!loading && !groups.length && !loadError && !message) return null;
  return (
    <section aria-label='继续观看' className={`mb-8 ${className || ''}`}>
      <h2 className='mb-4 text-xl font-bold text-gray-800 dark:text-gray-200'>
        继续观看
      </h2>
      {loadError && (
        <div
          role='alert'
          className='mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200'
        >
          {loadError}
          {groups.length ? '，下方保留本机记录。' : ''}
          <button
            type='button'
            onClick={() => setRevision((value) => value + 1)}
            className='ml-3 rounded px-2 py-1 underline focus-visible:ring-2 focus-visible:ring-green-500'
          >
            重试观看记录
          </button>
        </div>
      )}
      {message && (
        <div
          role='status'
          className='mb-3 flex flex-wrap items-center gap-3 rounded-lg bg-gray-100 p-3 text-sm dark:bg-gray-800'
        >
          <span>{message}</span>
          {!!undo.length && (
            <button
              type='button'
              onClick={undoLast}
              disabled={busy}
              className='rounded px-2 py-1 font-medium text-green-700 underline focus-visible:ring-2 focus-visible:ring-green-500 dark:text-green-400'
            >
              撤销
            </button>
          )}
          <button
            type='button'
            onClick={() => {
              setMessage('');
              setUndo([]);
            }}
            disabled={busy}
            className='rounded px-2 py-1 underline'
          >
            关闭
          </button>
        </div>
      )}
      <ScrollableRow>
        {loading && !groups.length
          ? Array.from({ length: 6 }, (_, index) => (
              <div
                key={index}
                aria-label='正在读取观看记录'
                className='w-28 min-w-[112px] sm:w-44 sm:min-w-[176px]'
              >
                <div className='aspect-[2/3] animate-pulse rounded-lg bg-gray-200 dark:bg-gray-800' />
              </div>
            ))
          : groups.map((group) => {
              const { key, record } = group.current;
              const [source, id] = splitRecordKey(key);
              const status = watchStatus(record);
              return (
                <div
                  key={group.key}
                  className='w-36 min-w-[144px] sm:w-44 sm:min-w-[176px]'
                >
                  <VideoCard
                    id={id}
                    title={record.title}
                    poster={record.cover}
                    year={record.year}
                    source={source}
                    source_name={record.source_name}
                    progress={
                      record.total_time > 0
                        ? (record.play_time / record.total_time) * 100
                        : 0
                    }
                    episodes={record.total_episodes}
                    currentEpisode={record.index}
                    query={record.search_title}
                    from='playrecord'
                    completed={status.completed}
                    statusLabel={status.label}
                    description={status.detail}
                    sourceCount={group.entries.length}
                    actionsDisabled={busy}
                    onRemove={() =>
                      changeGroup(group, { hidden_from_continue: true })
                    }
                    onToggleComplete={() =>
                      changeGroup(group, { completed: !status.completed })
                    }
                    type={record.total_episodes > 1 ? 'tv' : ''}
                  />
                </div>
              );
            })}
      </ScrollableRow>
    </section>
  );
}
