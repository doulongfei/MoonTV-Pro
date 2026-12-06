'use client';

import { ChevronRight, X } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';

import { splitRecordKey, watchStatus } from '@/lib/continue-watching';
import {
  clearAllFavorites,
  getAllFavorites,
  getAllPlayRecords,
  getFavoritesSnapshot,
  getPlayRecordsSnapshot,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import type { DoubanItem, Favorite, PlayRecord } from '@/lib/types';

import CapsuleSwitch from '@/components/CapsuleSwitch';
import ContinueWatching from '@/components/ContinueWatching';
import PageLayout from '@/components/PageLayout';
import ScrollableRow from '@/components/ScrollableRow';
import { useSite } from '@/components/SiteProvider';
import VideoCard from '@/components/VideoCard';

function CatalogSection({
  kind,
  title,
}: {
  kind: 'movie' | 'tv';
  title: string;
}) {
  const [items, setItems] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void getDoubanCategories(
      kind === 'movie'
        ? { kind, category: '热门', type: '全部' }
        : { kind, category: 'tv', type: 'tv' },
      controller.signal
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.code !== 200)
          throw new Error(result.message || `${title}暂时无法加载`);
        setItems(result.list);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error ? reason.message : `${title}暂时无法加载`
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [kind, title, revision]);
  return (
    <section aria-label={title} className='mb-8'>
      <div className='mb-4 flex items-center justify-between'>
        <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
          {title}
        </h2>
        <Link
          href={`/douban?type=${kind}`}
          className='flex items-center rounded text-sm text-gray-500 focus-visible:ring-2 focus-visible:ring-green-500 dark:text-gray-400'
          aria-label={`查看更多${title}`}
        >
          查看更多
          <ChevronRight aria-hidden='true' className='ml-1 h-4 w-4' />
        </Link>
      </div>
      {error && (
        <div
          role='alert'
          className='mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200'
        >
          {title}暂时无法加载。{error}
          <button
            type='button'
            disabled={loading}
            onClick={() => setRevision((value) => value + 1)}
            className='ml-3 rounded px-2 py-1 underline focus-visible:ring-2 focus-visible:ring-green-500'
          >
            重试{title}
          </button>
        </div>
      )}
      <ScrollableRow>
        {loading && !items.length
          ? Array.from({ length: 8 }, (_, index) => (
              <div
                key={index}
                aria-label={`正在加载${title}`}
                className='w-24 min-w-[96px] sm:w-44 sm:min-w-[180px]'
              >
                <div className='aspect-[2/3] animate-pulse rounded-lg bg-gray-200 dark:bg-gray-800' />
              </div>
            ))
          : items.map((item) => (
              <div
                key={item.id}
                className='w-24 min-w-[96px] sm:w-44 sm:min-w-[180px]'
              >
                <VideoCard
                  from='douban'
                  title={item.title}
                  poster={item.poster}
                  douban_id={item.id}
                  rate={item.rate}
                  year={item.year}
                  type={kind}
                />
              </div>
            ))}
      </ScrollableRow>
      {!loading && !error && !items.length && (
        <p className='py-4 text-sm text-gray-500'>暂无{title}内容</p>
      )}
    </section>
  );
}

function HomeClient() {
  const [activeTab, setActiveTab] = useState<'home' | 'favorites'>('home');
  const { announcement } = useSite();
  const [showAnnouncement, setShowAnnouncement] = useState(false);
  const announcementRef = useRef<HTMLDivElement>(null);
  const [favorites, setFavorites] = useState<Record<string, Favorite>>({});
  const [records, setRecords] = useState<Record<string, PlayRecord>>({});
  const [favoritesLoading, setFavoritesLoading] = useState(true);
  const [favoriteError, setFavoriteError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [favoriteRevision, setFavoriteRevision] = useState(0);
  const [clearing, setClearing] = useState(false);
  const clearBusy = useRef(false);

  useEffect(() => {
    if (!announcement) return;
    try {
      setShowAnnouncement(
        localStorage.getItem('hasSeenAnnouncement') !== announcement
      );
    } catch {
      setShowAnnouncement(true);
    }
  }, [announcement]);
  const closeAnnouncement = () => {
    setShowAnnouncement(false);
    try {
      localStorage.setItem('hasSeenAnnouncement', announcement || '');
    } catch {
      /* Page remains usable without storage. */
    }
  };
  useEffect(() => {
    if (!showAnnouncement) return;
    const previous = document.activeElement as HTMLElement | null;
    announcementRef.current
      ?.querySelector<HTMLButtonElement>('button')
      ?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowAnnouncement(false);
      }
      if (event.key !== 'Tab') return;
      const buttons =
        announcementRef.current?.querySelectorAll<HTMLButtonElement>('button');
      const first = buttons?.[0],
        last = buttons?.[buttons.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      previous?.focus();
    };
  }, [showAnnouncement]);

  useEffect(() => {
    if (activeTab !== 'favorites') return;
    let active = true;
    let favoriteVersion = 0;
    let historyVersion = 0;
    setFavoriteError('');
    setHistoryError('');
    setFavoritesLoading(true);
    try {
      const cached = getFavoritesSnapshot();
      if (cached) {
        setFavorites(cached);
        setFavoritesLoading(false);
      }
      const history = getPlayRecordsSnapshot();
      if (history) setRecords(history);
    } catch {
      /* Fresh requests below report errors separately. */
    }
    const stopFavorites = subscribeToDataUpdates<Record<string, Favorite>>(
      'favoritesUpdated',
      (value) => {
        ++favoriteVersion;
        if (active) {
          setFavorites(value);
          setFavoritesLoading(false);
        }
      }
    );
    const stopRecords = subscribeToDataUpdates<Record<string, PlayRecord>>(
      'playRecordsUpdated',
      (value) => {
        ++historyVersion;
        if (active) setRecords(value);
      }
    );
    const favoriteStarted = favoriteVersion,
      historyStarted = historyVersion;
    // Favorites are committed immediately; optional progress never gates cards.
    void getAllFavorites({ fresh: true })
      .then((value) => {
        if (active && favoriteVersion === favoriteStarted) setFavorites(value);
      })
      .catch((error) => {
        if (active)
          setFavoriteError(
            error instanceof Error ? error.message : '收藏暂时无法读取'
          );
      })
      .finally(() => {
        if (active) setFavoritesLoading(false);
      });
    void getAllPlayRecords({ fresh: true, strict: true })
      .then((value) => {
        if (active && historyVersion === historyStarted) setRecords(value);
      })
      .catch(() => {
        if (active) setHistoryError('观看进度暂时无法同步，收藏仍可直接播放。');
      });
    return () => {
      active = false;
      stopFavorites();
      stopRecords();
    };
  }, [activeTab, favoriteRevision]);

  const favoriteItems = useMemo(
    () =>
      Object.entries(favorites).sort(
        ([, left], [, right]) => right.save_time - left.save_time
      ),
    [favorites]
  );
  const clearFavorites = async () => {
    if (clearBusy.current) return;
    clearBusy.current = true;
    setClearing(true);
    setFavoriteError('');
    try {
      await clearAllFavorites();
    } catch (error) {
      setFavoriteError(
        error instanceof Error ? error.message : '清空收藏失败，请重试'
      );
    } finally {
      clearBusy.current = false;
      setClearing(false);
    }
  };

  return (
    <PageLayout>
      <div className='overflow-visible px-2 py-4 sm:px-10 sm:py-8'>
        <div className='mb-8 flex justify-center'>
          <CapsuleSwitch
            options={[
              { label: '首页', value: 'home' },
              { label: '收藏夹', value: 'favorites' },
            ]}
            active={activeTab}
            onChange={(value) => setActiveTab(value as 'home' | 'favorites')}
          />
        </div>
        <div className='mx-auto max-w-[95%]'>
          {activeTab === 'favorites' ? (
            <section aria-label='收藏夹' className='mb-8'>
              <div className='mb-4 flex items-center justify-between'>
                <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                  收藏夹
                </h2>
                {favoriteItems.length > 0 && (
                  <button
                    type='button'
                    disabled={clearing}
                    onClick={clearFavorites}
                    className='rounded px-3 py-2 text-sm text-gray-600 focus-visible:ring-2 focus-visible:ring-green-500 dark:text-gray-300'
                  >
                    {clearing ? '正在清空…' : '清空收藏'}
                  </button>
                )}
              </div>
              {favoriteError && (
                <div
                  role='alert'
                  className='mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200'
                >
                  {favoriteError}
                  {favoriteItems.length ? '，下方保留已有收藏。' : ''}
                  <button
                    type='button'
                    onClick={() => setFavoriteRevision((value) => value + 1)}
                    className='ml-3 rounded px-2 py-1 underline focus-visible:ring-2 focus-visible:ring-green-500'
                  >
                    重试收藏
                  </button>
                </div>
              )}
              {historyError && (
                <p role='status' className='mb-3 text-sm text-gray-500'>
                  {historyError}
                </p>
              )}
              <div className='grid grid-cols-3 gap-x-3 gap-y-6 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
                {favoritesLoading && !favoriteItems.length
                  ? Array.from({ length: 6 }, (_, index) => (
                      <div
                        key={index}
                        aria-label='正在加载收藏'
                        className='aspect-[2/3] animate-pulse rounded-lg bg-gray-200 dark:bg-gray-800'
                      />
                    ))
                  : favoriteItems.map(([key, favorite]) => {
                      const [source, id] = splitRecordKey(key);
                      const record = records[key];
                      const status = record ? watchStatus(record) : undefined;
                      return (
                        <VideoCard
                          key={key}
                          from='favorite'
                          id={id}
                          source={source}
                          title={favorite.title}
                          poster={favorite.cover}
                          year={favorite.year}
                          episodes={favorite.total_episodes}
                          source_name={favorite.source_name}
                          query={favorite.search_title}
                          currentEpisode={record?.index}
                          statusLabel={status?.label}
                          description={status?.detail}
                          completed={status?.completed}
                          type={favorite.total_episodes > 1 ? 'tv' : ''}
                        />
                      );
                    })}
              </div>
              {!favoritesLoading && !favoriteError && !favoriteItems.length && (
                <p className='py-8 text-center text-gray-500 dark:text-gray-400'>
                  暂无收藏内容
                </p>
              )}
            </section>
          ) : (
            <>
              <ContinueWatching />
              <CatalogSection kind='movie' title='热门电影' />
              <CatalogSection kind='tv' title='热门剧集' />
            </>
          )}
        </div>
      </div>
      {announcement && showAnnouncement && (
        <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4'>
          <div
            ref={announcementRef}
            role='dialog'
            aria-modal='true'
            aria-labelledby='home-announcement-title'
            className='w-full max-w-md rounded-xl bg-white p-6 shadow-xl dark:bg-gray-900'
          >
            <div className='mb-4 flex items-center justify-between'>
              <h2
                id='home-announcement-title'
                className='text-xl font-semibold'
              >
                提示
              </h2>
              <button
                type='button'
                onClick={closeAnnouncement}
                aria-label='关闭公告'
                className='rounded-lg p-2 focus-visible:ring-2 focus-visible:ring-green-500'
              >
                <X aria-hidden='true' size={20} />
              </button>
            </div>
            <p className='mb-6 whitespace-pre-line leading-relaxed text-gray-700 dark:text-gray-300'>
              {announcement}
            </p>
            <button
              type='button'
              onClick={closeAnnouncement}
              className='w-full rounded-lg bg-green-700 px-4 py-3 font-medium text-white focus-visible:ring-2 focus-visible:ring-green-500'
            >
              我知道了
            </button>
          </div>
        </div>
      )}
    </PageLayout>
  );
}

export default function Home() {
  return (
    <Suspense>
      <HomeClient />
    </Suspense>
  );
}
