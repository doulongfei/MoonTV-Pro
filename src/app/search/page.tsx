'use client';

import { Search, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';

import {
  addSearchHistory,
  clearSearchHistory,
  deleteSearchHistory,
  getSearchHistory,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  buildSearchSections,
  SearchResultGroup,
} from '@/lib/search-presentation';
import { mergeSearchResults, streamSearch } from '@/lib/search-stream';
import { SearchResult } from '@/lib/types';

import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

function SearchPageClient() {
  // 搜索历史
  const [searchHistory, setSearchHistory] = useState<string[]>([]);

  const router = useRouter();
  const searchParams = useSearchParams();
  const [draftQuery, setDraftQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [resultsQuery, setResultsQuery] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchRevision, setSearchRevision] = useState(0);
  const [showOtherResults, setShowOtherResults] = useState(false);
  const query = (searchParams.get('q') || '').trim().replace(/\s+/g, ' ');

  // 获取默认聚合设置：只读取用户本地设置，默认为 true
  const getDefaultAggregate = () => {
    if (typeof window !== 'undefined') {
      try {
        return localStorage.getItem('defaultAggregateSearch') !== 'false';
      } catch {
        // A blocked local store should not prevent searching.
      }
    }
    return true; // 默认启用聚合
  };

  const [viewMode, setViewMode] = useState<'agg' | 'all'>(() => {
    return getDefaultAggregate() ? 'agg' : 'all';
  });

  const sections = useMemo(
    () => buildSearchSections(searchResults, resultsQuery, viewMode === 'agg'),
    [searchResults, resultsQuery, viewMode]
  );

  useEffect(() => {
    // 无搜索参数时聚焦搜索框
    if (!query) document.getElementById('searchInput')?.focus();
  }, [query]);

  useEffect(() => {
    // 初始加载搜索历史
    void getSearchHistory()
      .then(setSearchHistory)
      .catch(() => undefined);

    // 监听搜索历史更新事件
    const unsubscribe = subscribeToDataUpdates(
      'searchHistoryUpdated',
      (newHistory: string[]) => {
        setSearchHistory(newHistory);
      }
    );

    return unsubscribe;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setDraftQuery(query);
    if (!query.trim()) {
      setShowResults(false);
      setIsLoading(false);
      return () => controller.abort();
    }
    setIsLoading(true);
    setSearchError(null);
    setSearchResults([]);
    setResultsQuery(query);
    setShowOtherResults(false);
    setShowResults(true);
    void addSearchHistory(query).catch(() => undefined);
    void streamSearch(query, controller.signal, (results) => {
      if (active)
        setSearchResults((previous) => mergeSearchResults(previous, results));
    })
      .then(({ partial, outcome }) => {
        if (!active) return;
        if (outcome === 'unavailable')
          setSearchError(
            '本次未能取得来源的有效响应，请稍后重试；这不代表没有该影片。'
          );
        else if (partial)
          setSearchError('部分来源请求失败或超时，已保留收到的搜索结果。');
      })
      .catch((error) => {
        if (active && !controller.signal.aborted) {
          setSearchError(
            error instanceof Error ? error.message : '搜索暂时不可用'
          );
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [query, searchRevision]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftQuery.trim().replace(/\s+/g, ' ');
    if (!trimmed) return;
    setDraftQuery(trimmed);
    // The URL effect is the sole request owner, including a retry of the same query.
    if (trimmed === query) setSearchRevision((revision) => revision + 1);
    else router.push(`/search?q=${encodeURIComponent(trimmed)}`);
  };

  const renderResults = (groups: SearchResultGroup[]) => (
    <div className='justify-start grid grid-cols-3 gap-x-2 gap-y-14 sm:gap-y-20 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
      {groups.map(({ key, items }) => {
        const item = items[0];
        // Links belong to the submitted request, never the editable draft.
        const cardQuery = resultsQuery !== item.title ? resultsQuery : '';
        return (
          <div key={`${viewMode}-${key}`} className='w-full'>
            {viewMode === 'agg' ? (
              <VideoCard from='search' items={items} query={cardQuery} />
            ) : (
              <VideoCard
                id={item.id}
                title={item.title}
                poster={item.poster}
                episodes={item.episodes.length}
                source={item.source}
                source_name={item.source_name}
                douban_id={item.douban_id?.toString()}
                query={cardQuery}
                year={item.year}
                from='search'
                type={item.episodes.length > 1 ? 'tv' : 'movie'}
              />
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <PageLayout activePath='/search'>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible mb-10'>
        {/* 搜索框 */}
        <div className='mb-8'>
          <form
            role='search'
            onSubmit={handleSearch}
            className='max-w-2xl mx-auto'
          >
            <div className='relative'>
              <Search className='absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400 dark:text-gray-500' />
              <input
                id='searchInput'
                type='text'
                aria-label='搜索电影、电视剧'
                value={draftQuery}
                onChange={(e) => setDraftQuery(e.target.value)}
                placeholder='搜索电影、电视剧...'
                className='w-full h-12 rounded-lg bg-gray-50/80 py-3 pl-10 pr-4 text-sm text-gray-700 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-green-400 focus:bg-white border border-gray-200/50 shadow-sm dark:bg-gray-800 dark:text-gray-300 dark:placeholder-gray-500 dark:focus:bg-gray-700 dark:border-gray-700'
              />
            </div>
          </form>
        </div>

        {/* 搜索结果或搜索历史 */}
        <div className='max-w-[95%] mx-auto mt-12 overflow-visible'>
          {showResults ? (
            <section className='mb-12'>
              {/* 标题 + 聚合开关 */}
              <div className='mb-8 flex flex-wrap items-center justify-between gap-4'>
                <div className='flex flex-wrap items-center gap-4'>
                  <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                    “{resultsQuery}” 的搜索结果
                  </h2>
                  {isLoading && (
                    <div className='flex items-center gap-2 px-3 py-1 bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400 text-xs rounded-full animate-pulse'>
                      <div className='w-2 h-2 bg-green-500 rounded-full animate-bounce'></div>
                      正在搜索来源…
                    </div>
                  )}
                </div>
                {/* 聚合开关 */}
                <label className='flex items-center gap-2 cursor-pointer select-none'>
                  <span className='text-sm text-gray-700 dark:text-gray-300'>
                    合并同片来源
                  </span>
                  <div className='relative'>
                    <input
                      type='checkbox'
                      aria-label='合并同片来源'
                      className='sr-only peer'
                      checked={viewMode === 'agg'}
                      onChange={() =>
                        setViewMode(viewMode === 'agg' ? 'all' : 'agg')
                      }
                    />
                    <div className='w-9 h-5 bg-gray-300 rounded-full peer-checked:bg-green-500 peer-focus-visible:ring-2 peer-focus-visible:ring-green-500 peer-focus-visible:ring-offset-2 transition-colors dark:bg-gray-600'></div>
                    <div className='absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform peer-checked:translate-x-4'></div>
                  </div>
                </label>
              </div>

              {searchError && (
                <div
                  role='status'
                  className='mb-6 rounded-lg border border-amber-500/30 p-4 text-sm text-amber-700 dark:text-amber-300'
                >
                  {searchError}
                  <button
                    type='button'
                    className='ml-3 underline'
                    onClick={() =>
                      setSearchRevision((revision) => revision + 1)
                    }
                  >
                    重试搜索
                  </button>
                </div>
              )}
              {isLoading && searchResults.length === 0 ? (
                /* 初始全屏 Loading */
                <div className='flex justify-center items-center h-40'>
                  <div className='animate-spin rounded-full h-8 w-8 border-b-2 border-green-500'></div>
                </div>
              ) : (
                <div className='space-y-12'>
                  {sections.exact.length > 0 && (
                    <section aria-label='标题匹配'>
                      <h3 className='mb-5 text-sm font-medium text-gray-600 dark:text-gray-400'>
                        标题匹配 · {sections.exact.length}
                      </h3>
                      {renderResults(sections.exact)}
                    </section>
                  )}
                  {sections.related.length > 0 && (
                    <section aria-label='可能相关'>
                      <h3 className='mb-5 text-sm font-medium text-gray-600 dark:text-gray-400'>
                        可能相关 · {sections.related.length}
                      </h3>
                      {renderResults(sections.related)}
                    </section>
                  )}
                  {sections.other.length > 0 && (
                    <section aria-label='其他来源返回的内容'>
                      {sections.exact.length === 0 &&
                        sections.related.length === 0 && (
                          <p className='mb-4 text-sm text-gray-600 dark:text-gray-400'>
                            {isLoading
                              ? '仍在查找匹配结果，也可以展开下方内容查看。'
                              : '暂未找到明确匹配的结果，可以展开下方内容查看别名或译名。'}
                          </p>
                        )}
                      <button
                        type='button'
                        aria-expanded={showOtherResults}
                        aria-controls='other-search-results'
                        onClick={() => setShowOtherResults((shown) => !shown)}
                        className='rounded-lg border border-gray-200 px-4 py-3 text-left text-sm text-gray-700 hover:border-green-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-500 dark:border-gray-700 dark:text-gray-300'
                      >
                        {showOtherResults ? '收起' : '展开'}其他来源返回的内容（
                        {sections.other.length}）
                      </button>
                      <p className='mt-2 text-xs text-gray-500 dark:text-gray-400'>
                        这些内容可能使用别名或译名，也可能与搜索词无关，已全部保留。
                      </p>
                      <div
                        id='other-search-results'
                        hidden={!showOtherResults}
                        className='mt-6'
                      >
                        {showOtherResults && renderResults(sections.other)}
                      </div>
                    </section>
                  )}
                  {!isLoading && !searchError && searchResults.length === 0 && (
                    <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                      未找到相关结果
                    </div>
                  )}
                </div>
              )}
            </section>
          ) : searchHistory.length > 0 ? (
            // 搜索历史
            <section className='mb-12'>
              <h2 className='mb-4 text-xl font-bold text-gray-800 text-left dark:text-gray-200'>
                搜索历史
                {searchHistory.length > 0 && (
                  <button
                    onClick={() => {
                      clearSearchHistory(); // 事件监听会自动更新界面
                    }}
                    className='ml-3 text-sm text-gray-500 hover:text-red-500 transition-colors dark:text-gray-400 dark:hover:text-red-500'
                  >
                    清空
                  </button>
                )}
              </h2>
              <div className='flex flex-wrap gap-2'>
                {searchHistory.map((item) => (
                  <div key={item} className='relative group'>
                    <button
                      onClick={() => {
                        setDraftQuery(item);
                        router.push(
                          `/search?q=${encodeURIComponent(item.trim())}`
                        );
                      }}
                      className='px-4 py-2 bg-gray-500/10 hover:bg-gray-300 rounded-full text-sm text-gray-700 transition-colors duration-200 dark:bg-gray-700/50 dark:hover:bg-gray-600 dark:text-gray-300'
                    >
                      {item}
                    </button>
                    {/* 删除按钮 */}
                    <button
                      aria-label='删除搜索历史'
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        deleteSearchHistory(item); // 事件监听会自动更新界面
                      }}
                      className='absolute -top-1 -right-1 w-4 h-4 opacity-0 group-hover:opacity-100 bg-gray-400 hover:bg-red-500 text-white rounded-full flex items-center justify-center text-[10px] transition-colors'
                    >
                      <X className='w-3 h-3' />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </PageLayout>
  );
}

export default function SearchPage() {
  return (
    <Suspense>
      <SearchPageClient />
    </Suspense>
  );
}
