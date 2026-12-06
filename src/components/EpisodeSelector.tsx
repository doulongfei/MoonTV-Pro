/* eslint-disable @next/next/no-img-element */

'use client';

import { useRouter } from 'next/navigation';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  probePlaybackUrl,
  SourceProbeError,
  SourceProbeResult,
} from '@/lib/player/probe';
import {
  getEpisodeUrl,
  resolveEpisodeMatch,
  sourceKey,
} from '@/lib/player/source-selection';
import { SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

interface VideoInfo {
  quality: string;
  loadSpeed: string;
  pingTime: number;
  hasError?: boolean;
}

export interface SourceHealth {
  status: 'playing' | 'healthy' | 'buffering' | 'failed';
  checkedAt: number;
  message?: string;
  quality?: string;
  /** 对应该线路中的集数，从 1 开始。 */
  episodeNumber?: number;
}

interface ProbeObservation {
  checkedAt: number;
  result?: SourceProbeResult;
  error?: string;
}

interface EpisodeSelectorProps {
  totalEpisodes: number;
  episodesPerPage?: number;
  /** 当前选中的集数，从 1 开始。 */
  value?: number;
  /** 保持既有接口：点击后的集索引从 0 开始。 */
  onChange?: (episodeIndex: number) => void;
  onSourceChange?: (source: string, id: string, title: string) => void;
  currentSource?: string;
  currentId?: string;
  currentState?: 'committed' | 'attempting' | 'pending';
  currentVideo?: SearchResult;
  requestedEpisodeTitle?: string;
  videoTitle?: string;
  videoYear?: string;
  availableSources?: SearchResult[];
  sourceSearchLoading?: boolean;
  sourceSearchError?: string | null;
  /** 兼容旧调用；未绑定集数的旧测速数据不作为本集可播放的证据。 */
  precomputedVideoInfo?: Map<string, VideoInfo>;
  sourceHealth?: ReadonlyMap<string, SourceHealth>;
  /** 由播放器的“查看其他线路”操作递增，打开面板并移入键盘焦点。 */
  openSourcesSignal?: number;
}

const healthLabels: Record<SourceHealth['status'], string> = {
  playing: '正在播放',
  healthy: '本集已播放',
  buffering: '正在缓冲',
  failed: '本集播放失败',
};

/** 选集与换源；展示候选不触发探测，只有明确点击才检测单条线路。 */
const EpisodeSelector: React.FC<EpisodeSelectorProps> = ({
  totalEpisodes,
  episodesPerPage = 50,
  value = 1,
  onChange,
  onSourceChange,
  currentSource,
  currentId,
  currentState = 'committed',
  currentVideo,
  requestedEpisodeTitle,
  videoTitle,
  availableSources = [],
  sourceSearchLoading = false,
  sourceSearchError = null,
  sourceHealth,
  openSourcesSignal,
}) => {
  const router = useRouter();
  const safePageSize = Math.max(1, episodesPerPage);
  const pageCount = Math.ceil(totalEpisodes / safePageSize);
  const [activeTab, setActiveTab] = useState<'episodes' | 'sources'>(
    openSourcesSignal || totalEpisodes <= 1 ? 'sources' : 'episodes'
  );
  const [currentPage, setCurrentPage] = useState(
    Math.max(0, Math.floor((value - 1) / safePageSize))
  );
  const [descending, setDescending] = useState(false);
  const [observations, setObservations] = useState<
    Map<string, ProbeObservation>
  >(new Map());
  const [probingKey, setProbingKey] = useState<string | null>(null);
  const probeControllerRef = useRef<AbortController | null>(null);
  const sourceTabRef = useRef<HTMLButtonElement>(null);
  const previousOpenSignal = useRef<number>();
  const categoryContainerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const current =
    currentVideo ||
    availableSources.find(
      (source) => source.source === currentSource && source.id === currentId
    );

  const cancelProbe = useCallback(() => {
    const controller = probeControllerRef.current;
    probeControllerRef.current = null;
    controller?.abort();
    setProbingKey(null);
  }, []);

  useEffect(
    () => () => {
      probeControllerRef.current?.abort();
      probeControllerRef.current = null;
    },
    []
  );

  useEffect(() => {
    cancelProbe();
  }, [value, currentSource, currentId, activeTab, cancelProbe]);

  useEffect(() => {
    setCurrentPage(
      Math.max(
        0,
        Math.min(pageCount - 1, Math.floor((value - 1) / safePageSize))
      )
    );
  }, [value, safePageSize, pageCount]);

  useEffect(() => {
    if (totalEpisodes <= 1) setActiveTab('sources');
  }, [totalEpisodes]);

  useEffect(() => {
    if (openSourcesSignal && openSourcesSignal !== previousOpenSignal.current) {
      previousOpenSignal.current = openSourcesSignal;
      setActiveTab('sources');
      sourceTabRef.current?.focus();
    }
  }, [openSourcesSignal]);

  const categories = useMemo(
    () =>
      Array.from({ length: pageCount }, (_, index) => {
        const start = index * safePageSize + 1;
        return `${start}-${Math.min(start + safePageSize - 1, totalEpisodes)}`;
      }),
    [pageCount, safePageSize, totalEpisodes]
  );

  useEffect(() => {
    const button = buttonRefs.current[currentPage];
    const container = categoryContainerRef.current;
    if (!button || !container || typeof container.scrollTo !== 'function')
      return;
    const containerRect = container.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    container.scrollTo({
      left:
        buttonRect.left -
        containerRect.left +
        container.scrollLeft -
        (containerRect.width - buttonRect.width) / 2,
      behavior: 'smooth',
    });
  }, [currentPage, pageCount, activeTab]);

  const handleProbe = async (key: string, url: string) => {
    cancelProbe();
    const controller = new AbortController();
    probeControllerRef.current = controller;
    setProbingKey(key);
    try {
      const result = await probePlaybackUrl(url, { signal: controller.signal });
      if (probeControllerRef.current !== controller) return;
      setObservations((previous) =>
        new Map(previous).set(key, { checkedAt: result.checkedAt, result })
      );
    } catch (error) {
      if (
        controller.signal.aborted ||
        probeControllerRef.current !== controller ||
        (error instanceof SourceProbeError && error.code === 'aborted')
      )
        return;
      setObservations((previous) =>
        new Map(previous).set(key, {
          checkedAt: Date.now(),
          error:
            error instanceof SourceProbeError
              ? error.message
              : '检测失败，请稍后重试',
        })
      );
    } finally {
      if (probeControllerRef.current === controller) {
        probeControllerRef.current = null;
        setProbingKey(null);
      }
    }
  };

  const currentStart = currentPage * safePageSize + 1;
  const currentEnd = Math.min(currentStart + safePageSize - 1, totalEpisodes);
  const episodes = Array.from(
    { length: Math.max(0, currentEnd - currentStart + 1) },
    (_, index) => (descending ? currentEnd - index : currentStart + index)
  );

  return (
    <div className='md:ml-2 px-4 py-0 h-full rounded-xl bg-black/10 dark:bg-white/5 flex flex-col border border-white/0 dark:border-white/30 overflow-hidden'>
      <div className='flex mb-1 -mx-6 flex-shrink-0' aria-label='剧集与线路'>
        {totalEpisodes > 1 && (
          <button
            type='button'
            aria-pressed={activeTab === 'episodes'}
            onClick={() => setActiveTab('episodes')}
            className={`flex-1 py-3 px-6 text-center transition-colors font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-500 ${
              activeTab === 'episodes'
                ? 'text-green-600 dark:text-green-400'
                : 'text-gray-700 hover:text-green-600 bg-black/5 dark:bg-white/5 dark:text-gray-300 dark:hover:text-green-400'
            }`}
          >
            选集
          </button>
        )}
        <button
          ref={sourceTabRef}
          type='button'
          aria-pressed={activeTab === 'sources'}
          onClick={() => setActiveTab('sources')}
          className={`flex-1 py-3 px-6 text-center transition-colors font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-500 ${
            activeTab === 'sources'
              ? 'text-green-600 dark:text-green-400'
              : 'text-gray-700 hover:text-green-600 bg-black/5 dark:bg-white/5 dark:text-gray-300 dark:hover:text-green-400'
          }`}
        >
          换源
        </button>
      </div>

      {activeTab === 'episodes' && (
        <>
          <div className='flex items-center gap-4 mb-4 border-b border-gray-300 dark:border-gray-700 -mx-6 px-6 flex-shrink-0'>
            <div className='flex-1 overflow-x-auto' ref={categoryContainerRef}>
              <div className='flex gap-2 min-w-max'>
                {categories.map((label, index) => (
                  <button
                    type='button'
                    key={label}
                    ref={(element) => {
                      buttonRefs.current[index] = element;
                    }}
                    onClick={() => setCurrentPage(index)}
                    aria-pressed={index === currentPage}
                    className={`w-20 relative py-2 text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0 text-center ${
                      index === currentPage
                        ? 'text-green-500 dark:text-green-400'
                        : 'text-gray-700 hover:text-green-600 dark:text-gray-300 dark:hover:text-green-400'
                    }`}
                  >
                    {label}
                    {index === currentPage && (
                      <span className='absolute bottom-0 left-0 right-0 h-0.5 bg-green-500 dark:bg-green-400' />
                    )}
                  </button>
                ))}
              </div>
            </div>
            <button
              type='button'
              aria-label={descending ? '按集数正序排列' : '按集数倒序排列'}
              className='flex-shrink-0 w-8 h-8 rounded-md flex items-center justify-center text-gray-700 hover:text-green-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:text-green-400 dark:hover:bg-white/20 transition-colors'
              onClick={() => setDescending((previous) => !previous)}
            >
              <svg
                aria-hidden='true'
                className='w-4 h-4'
                fill='none'
                stroke='currentColor'
                viewBox='0 0 24 24'
              >
                <path
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth='2'
                  d='M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4'
                />
              </svg>
            </button>
          </div>
          <div className='grid grid-cols-[repeat(auto-fill,minmax(40px,1fr))] auto-rows-[40px] gap-x-3 gap-y-3 overflow-y-auto h-full pb-4'>
            {episodes.map((episodeNumber) => (
              <button
                type='button'
                key={episodeNumber}
                onClick={() => onChange?.(episodeNumber - 1)}
                aria-label={`第 ${episodeNumber} 集`}
                aria-pressed={episodeNumber === value}
                className={`h-10 flex items-center justify-center text-sm font-medium rounded-md transition-colors ${
                  episodeNumber === value
                    ? 'bg-green-500 text-white shadow-lg shadow-green-500/25 dark:bg-green-600'
                    : 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-white/10 dark:text-gray-300 dark:hover:bg-white/20'
                }`}
              >
                {episodeNumber}
              </button>
            ))}
          </div>
        </>
      )}

      {activeTab === 'sources' && (
        <div className='flex flex-col min-h-0 h-full mt-3'>
          <p className='flex-shrink-0 mb-3 text-xs text-gray-500 dark:text-gray-400'>
            检测仅针对本集，需手动逐条进行，会临时占用带宽。
          </p>
          {sourceSearchLoading && (
            <p
              role='status'
              className='py-2 text-center text-sm text-gray-600 dark:text-gray-300'
            >
              正在查找线路…
            </p>
          )}
          {sourceSearchError && (
            <p
              role='status'
              className='py-2 text-center text-sm text-red-600 dark:text-red-400'
            >
              {sourceSearchError}
            </p>
          )}
          {!sourceSearchLoading &&
            !sourceSearchError &&
            availableSources.length === 0 && (
              <p className='py-8 text-center text-sm text-gray-600 dark:text-gray-300'>
                暂无可用线路
              </p>
            )}
          {availableSources.length > 0 && (
            <div className='flex-1 min-h-0 overflow-y-auto space-y-2 pb-8'>
              {availableSources.map((source) => {
                const key = sourceKey(source.source, source.id);
                const isCurrentSource =
                  source.source === currentSource && source.id === currentId;
                const currentLabel =
                  currentState === 'committed'
                    ? '当前线路'
                    : currentState === 'attempting'
                    ? '正在尝试'
                    : '待播放线路';
                const match = current
                  ? resolveEpisodeMatch(
                      current,
                      source,
                      value - 1,
                      requestedEpisodeTitle
                    )
                  : {
                      index: getEpisodeUrl(source, value) ? value - 1 : null,
                      exact: false,
                      reason: 'position',
                    };
                const url =
                  match.index === null
                    ? null
                    : getEpisodeUrl(source, match.index + 1);
                const observationKey = JSON.stringify([key, match.index, url]);
                const observation = observations.get(observationKey);
                const isProbing = probingKey === observationKey;
                const knownHealth = sourceHealth?.get(key);
                const health =
                  knownHealth &&
                  (knownHealth.episodeNumber === undefined ||
                    knownHealth.episodeNumber === (match.index ?? -1) + 1)
                    ? knownHealth
                    : undefined;
                const useHealth = Boolean(
                  health &&
                    (isCurrentSource ||
                      !observation ||
                      health.checkedAt >= observation.checkedAt)
                );
                const checkedAt = useHealth
                  ? health?.checkedAt
                  : observation?.checkedAt;
                const quality = useHealth
                  ? health?.quality
                  : observation?.result?.quality;
                const hasError = useHealth
                  ? health?.status === 'failed'
                  : Boolean(observation?.error);
                const status = isProbing
                  ? '正在检测本集…'
                  : useHealth && health
                  ? health.message || healthLabels[health.status]
                  : observation?.error ||
                    (observation?.result
                      ? '本集片段可加载（单次检测）'
                      : '本集尚未验证');

                return (
                  <div
                    key={key}
                    className={`rounded-lg border overflow-hidden ${
                      isCurrentSource
                        ? 'bg-green-500/10 dark:bg-green-500/20 border-green-500/30'
                        : 'border-gray-300/50 dark:border-white/10'
                    }`}
                  >
                    <button
                      type='button'
                      disabled={isCurrentSource || !url || !onSourceChange}
                      aria-pressed={isCurrentSource}
                      aria-label={
                        isCurrentSource
                          ? `${currentLabel}：${source.source_name}`
                          : `切换到 ${source.source_name} 的本集`
                      }
                      onClick={() => {
                        cancelProbe();
                        onSourceChange?.(
                          source.source,
                          source.id,
                          source.title
                        );
                      }}
                      className='w-full text-left flex items-start gap-3 px-2 py-3 transition-colors enabled:hover:bg-gray-200/50 dark:enabled:hover:bg-white/10 disabled:cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-500'
                    >
                      <span className='flex-shrink-0 w-12 h-16 bg-gray-300 dark:bg-gray-600 rounded overflow-hidden'>
                        {source.poster && (
                          <img
                            src={processImageUrl(source.poster)}
                            alt=''
                            loading='lazy'
                            className='w-full h-full object-cover'
                            onError={(event) => {
                              event.currentTarget.style.display = 'none';
                            }}
                          />
                        )}
                      </span>
                      <span className='flex-1 min-w-0 space-y-2'>
                        <span className='flex justify-between gap-2'>
                          <span className='font-medium text-sm truncate text-gray-900 dark:text-gray-100'>
                            {source.title}
                          </span>
                          {quality && quality !== '未知' && (
                            <span className='text-xs text-gray-600 dark:text-gray-300'>
                              {quality}
                            </span>
                          )}
                        </span>
                        <span className='flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300'>
                          <span className='px-1.5 py-0.5 border border-gray-500/50 rounded'>
                            {source.source_name}
                          </span>
                          {isCurrentSource && (
                            <span className='text-green-600 dark:text-green-400'>
                              {currentLabel}
                            </span>
                          )}
                          <span>
                            {url
                              ? '有本集'
                              : match.reason === 'ambiguous'
                              ? '集名重复，无法对应'
                              : '缺少本集或集名不匹配'}
                          </span>
                        </span>
                        {!isCurrentSource && url && !match.exact && (
                          <span className='block text-xs text-amber-700 dark:text-amber-400'>
                            集序对应，请核对版本
                          </span>
                        )}
                      </span>
                    </button>
                    <div className='px-3 pb-3 space-y-2'>
                      <p
                        role='status'
                        className={`text-xs ${
                          hasError
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-gray-600 dark:text-gray-400'
                        }`}
                      >
                        {url ? status : '无法检测本集'}
                      </p>
                      {checkedAt !== undefined &&
                        Number.isFinite(checkedAt) &&
                        checkedAt > 0 && (
                          <p className='text-xs text-gray-500 dark:text-gray-400'>
                            {useHealth ? '观测' : '实测'}{' '}
                            <time dateTime={new Date(checkedAt).toISOString()}>
                              {new Date(checkedAt).toLocaleString('zh-CN', {
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}
                            </time>
                          </p>
                        )}
                      {!isCurrentSource && url && (
                        <button
                          type='button'
                          onClick={() =>
                            isProbing
                              ? cancelProbe()
                              : void handleProbe(observationKey, url)
                          }
                          aria-label={
                            isProbing
                              ? `取消检测 ${source.source_name}`
                              : `检测 ${source.source_name} 的本集`
                          }
                          className='text-xs px-3 py-1.5 rounded-md border border-gray-400/50 dark:border-gray-500 text-gray-700 dark:text-gray-300 hover:text-green-600 dark:hover:text-green-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-500'
                        >
                          {isProbing
                            ? '取消检测'
                            : observation
                            ? '重新检测本集'
                            : '检测本集'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              <div className='pt-2 border-t border-gray-400 dark:border-gray-700'>
                <button
                  type='button'
                  disabled={!videoTitle}
                  onClick={() =>
                    videoTitle &&
                    router.push(`/search?q=${encodeURIComponent(videoTitle)}`)
                  }
                  className='w-full text-center text-xs text-gray-500 dark:text-gray-400 hover:text-green-500 dark:hover:text-green-400 transition-colors py-2'
                >
                  影片匹配有误？点击去搜索
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default EpisodeSelector;
