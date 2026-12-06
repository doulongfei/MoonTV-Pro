'use client';

import { useSearchParams } from 'next/navigation';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  DoubanCategoriesParams,
  getDoubanCategories,
} from '@/lib/douban.client';
import type { DoubanItem } from '@/lib/types';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import DoubanSelector from '@/components/DoubanSelector';
import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

type CategoryType = 'movie' | 'tv' | 'show';
interface CategoryRequest {
  params: DoubanCategoriesParams;
  controller: AbortController;
  nextStart: number;
  hasMore: boolean;
  pending: boolean;
  failed: boolean;
}

const PAGE_SIZE = 25;
const skeletonData = Array.from({ length: PAGE_SIZE }, (_, index) => index);

function DoubanCategoryContent({ type }: { type: CategoryType }) {
  const [primarySelection, setPrimarySelection] = useState(
    type === 'movie' ? '热门' : ''
  );
  const [secondarySelection, setSecondarySelection] = useState(
    type === 'movie' ? '全部' : type
  );
  const [doubanData, setDoubanData] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [initialRetry, setInitialRetry] = useState(0);
  const requestRef = useRef<CategoryRequest | null>(null);
  const loadingRef = useRef<HTMLDivElement>(null);

  const params = useMemo<DoubanCategoriesParams>(
    () => ({
      kind: type === 'movie' ? 'movie' : 'tv',
      category: type === 'movie' ? primarySelection : type,
      type: secondarySelection,
      pageLimit: PAGE_SIZE,
    }),
    [type, primarySelection, secondarySelection]
  );

  const loadPage = useCallback(
    async (request: CategoryRequest, start: number) => {
      const isCurrent = () =>
        requestRef.current === request && !request.controller.signal.aborted;
      if (!isCurrent() || request.pending) return;

      request.pending = true;
      request.failed = false;
      const initial = start === 0;
      if (initial) {
        setLoading(true);
        setError(null);
      } else {
        setIsLoadingMore(true);
        setMoreError(null);
      }
      try {
        const data = await getDoubanCategories(
          { ...request.params, pageStart: start },
          request.controller.signal
        );
        if (!isCurrent()) return;
        if (data.code !== 200 || !Array.isArray(data.list)) {
          throw new Error(data.message || '暂时无法加载内容');
        }
        setDoubanData((previous) => {
          if (!isCurrent()) return previous;
          const items = new Map<string, DoubanItem>();
          if (!initial) previous.forEach((item) => items.set(item.id, item));
          data.list.forEach((item) => items.set(item.id, item));
          return Array.from(items.values());
        });
        // Advance only after success. A failed retry requests the same offset,
        // including when overlapping provider pages contain duplicate items.
        request.nextStart = start + PAGE_SIZE;
        request.hasMore = data.list.length === PAGE_SIZE;
        setHasMore(request.hasMore);
      } catch (reason) {
        if (!isCurrent()) return;
        request.failed = true;
        const message =
          reason instanceof Error && reason.name === 'TimeoutError'
            ? '加载超时，请重试。'
            : '暂时无法加载内容，请稍后重试。';
        if (initial) setError(message);
        else setMoreError(message);
      } finally {
        if (isCurrent()) {
          request.pending = false;
          if (initial) setLoading(false);
          else setIsLoadingMore(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const request: CategoryRequest = {
      params,
      controller: new AbortController(),
      nextStart: 0,
      hasMore: false,
      pending: false,
      failed: false,
    };
    requestRef.current = request;
    setDoubanData([]);
    setHasMore(false);
    setIsLoadingMore(false);
    setMoreError(null);
    void loadPage(request, 0);
    return () => {
      request.controller.abort();
      if (requestRef.current === request) requestRef.current = null;
    };
  }, [params, initialRetry, loadPage]);

  const loadMore = useCallback(
    (retry = false) => {
      const request = requestRef.current;
      if (
        request &&
        request.hasMore &&
        request.nextStart > 0 &&
        (!request.failed || retry)
      ) {
        void loadPage(request, request.nextStart);
      }
    },
    [loadPage]
  );

  useEffect(() => {
    if (
      !hasMore ||
      loading ||
      isLoadingMore ||
      error ||
      moreError ||
      !loadingRef.current ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { threshold: 0.1 }
    );
    observer.observe(loadingRef.current);
    return () => observer.disconnect();
  }, [hasMore, loading, isLoadingMore, error, moreError, loadMore]);

  const handlePrimaryChange = (value: string) => {
    if (value === primarySelection) return;
    requestRef.current?.controller.abort();
    setLoading(true);
    setPrimarySelection(value);
  };
  const handleSecondaryChange = (value: string) => {
    if (value === secondarySelection) return;
    requestRef.current?.controller.abort();
    setLoading(true);
    setSecondarySelection(value);
  };
  const title = type === 'movie' ? '电影' : type === 'tv' ? '电视剧' : '综艺';

  return (
    <PageLayout activePath={'/douban?type=' + type}>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible'>
        <div className='mb-6 sm:mb-8 space-y-4 sm:space-y-6'>
          <div>
            <h1 className='text-2xl sm:text-3xl font-bold text-gray-800 mb-1 sm:mb-2 dark:text-gray-200'>
              {title}
            </h1>
            <p className='text-sm sm:text-base text-gray-600 dark:text-gray-400'>
              来自豆瓣的精选内容
            </p>
          </div>
          <div className='bg-white/60 dark:bg-gray-800/40 rounded-2xl p-4 sm:p-6 border border-gray-200/30 dark:border-gray-700/30 backdrop-blur-sm'>
            <DoubanSelector
              type={type}
              primarySelection={primarySelection}
              secondarySelection={secondarySelection}
              onPrimaryChange={handlePrimaryChange}
              onSecondaryChange={handleSecondaryChange}
            />
          </div>
        </div>

        <div
          className='max-w-[95%] mx-auto mt-8 overflow-visible'
          aria-busy={loading}
        >
          {error && (
            <div
              role='alert'
              className='mb-6 rounded-lg border border-amber-500/30 p-4 text-sm text-amber-700 dark:text-amber-300'
            >
              <p>{error}</p>
              <button
                type='button'
                onClick={() => setInitialRetry((value) => value + 1)}
                className='mt-2 underline'
              >
                重新加载
              </button>
            </div>
          )}
          {loading && (
            <p role='status' className='sr-only'>
              正在加载内容
            </p>
          )}
          <div className='grid grid-cols-3 gap-x-2 gap-y-12 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fit,minmax(160px,1fr))] sm:gap-x-8 sm:gap-y-20'>
            {loading
              ? skeletonData.map((index) => <DoubanCardSkeleton key={index} />)
              : doubanData.map((item) => (
                  <div key={item.id} className='w-full'>
                    <VideoCard
                      from='douban'
                      title={item.title}
                      poster={item.poster}
                      douban_id={item.id}
                      rate={item.rate}
                      year={item.year}
                      type={type === 'movie' ? 'movie' : ''}
                    />
                  </div>
                ))}
          </div>

          {hasMore && !loading && !error && (
            <div ref={loadingRef} className='mt-12 py-8 text-center'>
              {moreError ? (
                <div
                  role='alert'
                  className='text-sm text-amber-700 dark:text-amber-300'
                >
                  <p>{moreError} 已加载的内容仍可查看。</p>
                  <button
                    type='button'
                    onClick={() => loadMore(true)}
                    className='mt-2 underline'
                  >
                    重试加载更多
                  </button>
                </div>
              ) : (
                <button
                  type='button'
                  disabled={isLoadingMore}
                  onClick={() => loadMore()}
                  className='rounded-lg border border-gray-300 px-5 py-2 text-sm text-gray-700 disabled:opacity-60 dark:border-gray-600 dark:text-gray-300'
                >
                  {isLoadingMore ? '加载中…' : '加载更多'}
                </button>
              )}
            </div>
          )}
          {!loading && !error && !hasMore && doubanData.length > 0 && (
            <p className='text-center text-gray-500 py-8'>已加载全部内容</p>
          )}
          {!loading && !error && doubanData.length === 0 && (
            <p className='text-center text-gray-500 py-8'>暂无相关内容</p>
          )}
        </div>
      </div>
    </PageLayout>
  );
}

function DoubanPageClient() {
  const searchParams = useSearchParams();
  const requestedType = searchParams.get('type');
  const type =
    requestedType === 'tv' || requestedType === 'show'
      ? requestedType
      : 'movie';
  // A URL category change owns fresh selector state and cancels the old scope.
  return <DoubanCategoryContent key={type} type={type} />;
}

export default function DoubanPage() {
  return (
    <Suspense>
      <DoubanPageClient />
    </Suspense>
  );
}
