'use client';

import {
  CheckCircle,
  Heart,
  Link as LinkIcon,
  PlayCircle,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  deleteFavorite,
  deletePlayRecord,
  generateStorageKey,
  isFavorited,
  saveFavorite,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  getRecentSuccessfulSource,
  selectInitialSource,
} from '@/lib/player/source-selection';
import type { Favorite, SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import { ImagePlaceholder } from '@/components/ImagePlaceholder';

interface VideoCardProps {
  id?: string;
  source?: string;
  title?: string;
  query?: string;
  poster?: string;
  episodes?: number;
  source_name?: string;
  progress?: number;
  year?: string;
  from: 'playrecord' | 'favorite' | 'search' | 'douban';
  currentEpisode?: number;
  douban_id?: string;
  onDelete?: () => void;
  rate?: string;
  items?: SearchResult[];
  type?: string;
  completed?: boolean;
  statusLabel?: string;
  description?: string;
  sourceCount?: number;
  onRemove?: () => Promise<void>;
  onToggleComplete?: () => Promise<void>;
  actionsDisabled?: boolean;
}

export default function VideoCard({
  id,
  source,
  title = '',
  query = '',
  poster = '',
  episodes,
  source_name,
  progress = 0,
  year,
  from,
  currentEpisode,
  douban_id,
  onDelete,
  rate,
  items,
  type = '',
  completed = false,
  statusLabel,
  description,
  sourceCount,
  onRemove,
  onToggleComplete,
  actionsDisabled = false,
}: VideoCardProps) {
  const isAggregate = from === 'search' && Boolean(items?.length);
  const first = isAggregate ? items?.[0] : undefined;
  const actualTitle = first?.title ?? title;
  const actualPoster = first?.poster ?? poster;
  const actualSource = first?.source ?? source;
  const actualId = first?.id ?? id;
  const actualYear = first?.year ?? year;
  const actualSourceName =
    first?.source_name || source_name || actualSource || '';
  const actualEpisodes = first?.episodes.length ?? episodes;
  const doubanId = String(first?.douban_id || douban_id || '');
  const validDoubanId = /^[1-9]\d*$/.test(doubanId);
  const identity = generateStorageKey(actualSource || '', actualId || '');
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const busyRef = useRef(false);
  const [favorited, setFavorited] = useState(from === 'favorite');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    setImageLoaded(false);
    setImageFailed(false);
  }, [actualPoster]);

  useEffect(() => {
    let active = true;
    let version = 0;
    setActionError('');
    setFavorited(from === 'favorite');
    if (from === 'douban' || !actualSource || !actualId || isAggregate) return;
    const unsubscribe = subscribeToDataUpdates<Record<string, Favorite>>(
      'favoritesUpdated',
      (favorites) => {
        ++version;
        if (active) setFavorited(Boolean(favorites[identity]));
      }
    );
    const readVersion = version;
    void isFavorited(actualSource, actualId)
      .then((value) => {
        if (active && version === readVersion) setFavorited(value);
      })
      .catch(() => {
        if (active && version === readVersion)
          setActionError('收藏状态暂时无法读取，可重试收藏操作。');
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [from, actualSource, actualId, identity, isAggregate]);

  const href = useMemo(() => {
    if (from !== 'douban' && (!actualSource || !actualId)) return null;
    const params = new URLSearchParams({ title: actualTitle.trim() });
    if (actualYear) params.set('year', actualYear);
    const searchType =
      type || (first ? (first.episodes.length === 1 ? 'movie' : 'tv') : '');
    if (searchType) params.set('stype', searchType);
    if (query) params.set('stitle', query.trim());
    if (from !== 'douban') {
      const recent =
        hydrated && isAggregate
          ? getRecentSuccessfulSource({ title: actualTitle, year: actualYear })
          : undefined;
      const preferred =
        isAggregate && items
          ? selectInitialSource(items, {
              title: actualTitle,
              year: actualYear,
              episodeNumber: recent?.episodeNumber || 1,
            })
          : undefined;
      params.set('source', preferred?.source || actualSource || '');
      params.set('id', preferred?.id || actualId || '');
      if (isAggregate) params.set('prefer', 'true');
    }
    if (completed) params.set('episode', '1');
    return `/play?${params}`;
  }, [
    from,
    actualSource,
    actualId,
    actualTitle,
    actualYear,
    type,
    first,
    query,
    hydrated,
    isAggregate,
    items,
    completed,
  ]);

  const runAction = useCallback(
    async (operation: () => Promise<void>) => {
      if (busyRef.current || actionsDisabled) return;
      busyRef.current = true;
      const startedFor = identity;
      setBusy(true);
      setActionError('');
      try {
        await operation();
      } catch (error) {
        if (mountedRef.current && identityRef.current === startedFor)
          setActionError(
            error instanceof Error ? error.message : '操作未能完成，请重试。'
          );
      } finally {
        busyRef.current = false;
        if (mountedRef.current && identityRef.current === startedFor)
          setBusy(false);
      }
    },
    [identity, actionsDisabled]
  );

  const toggleFavorite = () =>
    runAction(async () => {
      if (!actualSource || !actualId) return;
      if (favorited) await deleteFavorite(actualSource, actualId);
      else
        await saveFavorite(actualSource, actualId, {
          title: actualTitle,
          source_name: actualSourceName,
          year: actualYear || '',
          cover: actualPoster,
          total_episodes: actualEpisodes || 1,
          save_time: Date.now(),
          search_title: query,
        });
      if (mountedRef.current && identityRef.current === identity)
        setFavorited(!favorited);
    });
  const removeRecord = () =>
    runAction(async () => {
      if (onRemove) return onRemove();
      if (actualSource && actualId) {
        await deletePlayRecord(actualSource, actualId);
        onDelete?.();
      }
    });
  const showFavorite =
    from !== 'douban' && !isAggregate && Boolean(actualSource && actualId);
  const label = `${
    completed ? '从头重播' : from === 'playrecord' ? '继续观看' : '播放'
  } ${actualTitle}${actualYear ? `（${actualYear}）` : ''}`;
  const card = (
    <>
      <div className='relative aspect-[2/3] overflow-hidden rounded-lg bg-gray-200 dark:bg-gray-800'>
        {(!imageLoaded || imageFailed || !actualPoster) && (
          <ImagePlaceholder aspectRatio='aspect-[2/3]' />
        )}
        {actualPoster && !imageFailed && (
          <Image
            src={processImageUrl(actualPoster)}
            alt={actualTitle}
            fill
            className='object-cover'
            referrerPolicy='no-referrer'
            onLoadingComplete={() => setImageLoaded(true)}
            onError={() => setImageFailed(true)}
          />
        )}
        <div
          aria-hidden='true'
          className='absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
        >
          <PlayCircle size={48} className='text-white' />
        </div>
        {rate && from === 'douban' && (
          <span className='absolute right-2 top-2 rounded-full bg-pink-600 px-2 py-1 text-xs font-bold text-white'>
            {rate}
          </span>
        )}
        {actualEpisodes && actualEpisodes > 1 ? (
          <span className='absolute right-2 top-2 rounded bg-green-700 px-2 py-1 text-xs text-white'>
            {currentEpisode
              ? `${currentEpisode}/${actualEpisodes}`
              : `${actualEpisodes} 集`}
          </span>
        ) : null}
      </div>
      {from === 'playrecord' && (
        <div
          role='progressbar'
          aria-label={`${actualTitle} 本集观看进度`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(Math.min(100, Math.max(0, progress)))}
          className='mt-1 h-1 overflow-hidden rounded bg-gray-200 dark:bg-gray-700'
        >
          <div
            className='h-full bg-green-500'
            style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
          />
        </div>
      )}
      <h3
        className='mt-2 truncate text-sm font-semibold text-gray-900 dark:text-gray-100'
        title={actualTitle}
      >
        {actualTitle}
      </h3>
      {statusLabel && (
        <p className='mt-1 text-xs font-medium text-green-700 dark:text-green-400'>
          {statusLabel}
        </p>
      )}
      {description && (
        <p className='mt-1 text-xs leading-relaxed text-gray-600 dark:text-gray-300'>
          {description}
        </p>
      )}
      {from !== 'douban' && (
        <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
          {actualSourceName}
          {sourceCount && sourceCount > 1
            ? ` · ${sourceCount} 条线路记录`
            : isAggregate
            ? ` · ${items?.length} 条来源`
            : ''}
        </p>
      )}
    </>
  );
  const actionClass =
    'inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg px-2 text-gray-600 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 disabled:opacity-50 dark:text-gray-300 dark:hover:bg-gray-800';

  return (
    <article className='group relative w-full rounded-lg'>
      {href ? (
        <Link
          href={href}
          prefetch={false}
          aria-label={label}
          className='block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500'
        >
          {card}
        </Link>
      ) : (
        <div>{card}</div>
      )}
      <div className='mt-1 flex flex-wrap items-center gap-1'>
        {showFavorite && (
          <button
            type='button'
            className={actionClass}
            aria-label={`${favorited ? '取消收藏' : '收藏'} ${actualTitle}`}
            aria-pressed={favorited}
            disabled={busy || actionsDisabled}
            onClick={toggleFavorite}
          >
            <Heart
              aria-hidden='true'
              size={19}
              className={favorited ? 'fill-red-500 text-red-500' : ''}
            />
          </button>
        )}
        {from === 'playrecord' && (
          <button
            type='button'
            className={actionClass}
            aria-label={`移出继续观看 ${actualTitle}`}
            title='移出继续观看'
            disabled={busy || actionsDisabled}
            onClick={removeRecord}
          >
            <Trash2 aria-hidden='true' size={18} />
          </button>
        )}
        {onToggleComplete && (
          <button
            type='button'
            className={actionClass}
            aria-label={`${
              completed ? '改为继续观看' : '标记已看完'
            } ${actualTitle}`}
            title={completed ? '改为继续观看' : '标记已看完'}
            disabled={busy || actionsDisabled}
            onClick={() => runAction(onToggleComplete)}
          >
            {completed ? (
              <RotateCcw aria-hidden='true' size={18} />
            ) : (
              <CheckCircle aria-hidden='true' size={18} />
            )}
          </button>
        )}
        {validDoubanId && (from === 'douban' || from === 'search') && (
          <a
            href={`https://movie.douban.com/subject/${doubanId}`}
            target='_blank'
            rel='noopener noreferrer'
            className={actionClass}
            aria-label={`在豆瓣查看 ${actualTitle}（新标签页）`}
          >
            <LinkIcon aria-hidden='true' size={17} />
          </a>
        )}
      </div>
      {actionError && (
        <p
          role='alert'
          className='mt-1 text-xs leading-relaxed text-red-600 dark:text-red-400'
        >
          {actionError}
        </p>
      )}
    </article>
  );
}
