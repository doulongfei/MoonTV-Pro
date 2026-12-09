'use client';

import { useRouter } from 'next/navigation';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { selectPlayGroup } from '@/lib/player/play-groups';
import { SourceProbeError } from '@/lib/player/probe';
import {
  createSourceProbeObservation,
  getSourceProbeObservation,
  sourceObservationKey,
  SourceProbeObservation,
} from '@/lib/player/source-observations';
import { probeFreshSourceEpisode } from '@/lib/player/source-probe';
import {
  getEpisodeLabel,
  getEpisodeOrder,
  getEpisodeUrl,
  resolveEpisodeMatch,
  sourceKey,
} from '@/lib/player/source-selection';
import { SearchResult } from '@/lib/types';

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

export type EpisodeSelectorTab = 'episodes' | 'sources';

interface EpisodeSelectorProps {
  totalEpisodes: number;
  episodesPerPage?: number;
  /** 当前选中的集数，从 1 开始。 */
  value?: number;
  /** 保持既有接口：点击后的集索引从 0 开始。 */
  onChange?: (episodeIndex: number) => void;
  onSourceChange?: (source: string, id: string, title: string) => void;
  onGroupChange?: (groupId: string) => void;
  currentSource?: string;
  currentId?: string;
  currentState?: 'committed' | 'attempting' | 'pending' | 'failed';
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
  /** 侧栏与弹窗共享当前观看会话的检测结果，不写入浏览器存储。 */
  probeMap?: ReadonlyMap<string, SourceProbeObservation>;
  onProbeChange?: (key: string, observation: SourceProbeObservation) => void;
  onSourceRefreshed?: (source: SearchResult) => void;
  defaultTab?: EpisodeSelectorTab;
  activeTab?: EpisodeSelectorTab;
  onTabChange?: (tab: EpisodeSelectorTab) => void;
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
  onGroupChange,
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
  probeMap,
  onProbeChange,
  onSourceRefreshed,
  defaultTab,
  activeTab: controlledTab,
  onTabChange,
  openSourcesSignal,
}) => {
  const router = useRouter();
  const safePageSize = Math.max(1, episodesPerPage);
  const pageCount = Math.ceil(totalEpisodes / safePageSize);
  const [localTab, setLocalTab] = useState<EpisodeSelectorTab>(
    defaultTab ||
      (openSourcesSignal || totalEpisodes <= 1 ? 'sources' : 'episodes')
  );
  const activeTab = controlledTab || localTab;
  const tabChosenRef = useRef(false);
  const [currentPage, setCurrentPage] = useState(
    Math.max(0, Math.floor((value - 1) / safePageSize))
  );
  const [descending, setDescending] = useState(false);
  const [localObservations, setLocalObservations] = useState<
    Map<string, SourceProbeObservation>
  >(new Map());
  const observations = probeMap || localObservations;
  const [refreshedSources, setRefreshedSources] = useState<
    Map<string, { original: SearchResult; detail: SearchResult }>
  >(new Map());
  const [sourceQuery, setSourceQuery] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [probingKey, setProbingKey] = useState<string | null>(null);
  const [probePhase, setProbePhase] = useState<'refreshing' | 'media'>(
    'refreshing'
  );
  const probeControllerRef = useRef<AbortController | null>(null);
  const sourceTabRef = useRef<HTMLButtonElement>(null);
  const previousOpenSignal = useRef<number>();
  const categoryContainerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const candidates = useMemo(
    () =>
      availableSources.map((source) => {
        // 当前线路以实际附着的详情为准，后到的搜索摘要不能换掉它的 URL 版本。
        if (
          currentVideo?.source === source.source &&
          currentVideo.id === source.id
        )
          return currentVideo;
        const refreshed = refreshedSources.get(
          sourceKey(source.source, source.id)
        );
        return refreshed?.original === source ? refreshed.detail : source;
      }),
    [availableSources, refreshedSources, currentVideo]
  );
  const current =
    currentVideo ||
    candidates.find(
      (source) => source.source === currentSource && source.id === currentId
    );
  const episodeSource = useMemo(
    () => current || { episodes: Array<string>(totalEpisodes).fill('') },
    [current, totalEpisodes]
  );
  const episodeOrder = useMemo(() => {
    const order = getEpisodeOrder(episodeSource);
    return descending ? order.reverse() : order;
  }, [episodeSource, descending]);
  const setActiveTab = useCallback(
    (tab: EpisodeSelectorTab) => {
      tabChosenRef.current = true;
      setLocalTab(tab);
      onTabChange?.(tab);
    },
    [onTabChange]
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
  }, [
    value,
    requestedEpisodeTitle,
    currentSource,
    currentId,
    activeTab,
    cancelProbe,
  ]);

  useEffect(() => {
    setCurrentPage(
      Math.max(
        0,
        Math.min(
          pageCount - 1,
          Math.floor(episodeOrder.indexOf(value - 1) / safePageSize)
        )
      )
    );
  }, [value, episodeOrder, safePageSize, pageCount]);

  useEffect(() => {
    if (controlledTab || tabChosenRef.current || !totalEpisodes) return;
    setLocalTab(defaultTab || (totalEpisodes > 1 ? 'episodes' : 'sources'));
  }, [controlledTab, defaultTab, totalEpisodes]);

  useEffect(() => {
    if (openSourcesSignal && openSourcesSignal !== previousOpenSignal.current) {
      previousOpenSignal.current = openSourcesSignal;
      setActiveTab('sources');
      sourceTabRef.current?.focus();
    }
  }, [openSourcesSignal, setActiveTab]);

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

  const handleProbe = async (source: SearchResult, episodeIndex: number) => {
    cancelProbe();
    const controller = new AbortController();
    probeControllerRef.current = controller;
    const key = sourceKey(source.source, source.id);
    setProbingKey(key);
    setProbePhase('refreshing');
    let checkedSource = source;
    let checkedIndex = episodeIndex;
    const publish = (
      value: Pick<SourceProbeObservation, 'checkedAt' | 'result' | 'error'>
    ) => {
      const observationKey = sourceObservationKey(checkedSource, checkedIndex);
      const observation = createSourceProbeObservation(
        checkedSource,
        checkedIndex,
        value
      );
      if (!observationKey || !observation) return;
      setLocalObservations((previous) =>
        new Map(previous).set(observationKey, observation)
      );
      onProbeChange?.(observationKey, observation);
    };
    try {
      const result = await probeFreshSourceEpisode({
        source,
        current: current || source,
        currentIndex: value - 1,
        requestedTitle: requestedEpisodeTitle,
        signal: controller.signal,
        onDetail: (detail, index) => {
          if (
            probeControllerRef.current !== controller ||
            controller.signal.aborted
          )
            return;
          checkedSource = detail;
          checkedIndex = index ?? -1;
          const original =
            availableSources.find(
              (item) => sourceKey(item.source, item.id) === key
            ) || source;
          setRefreshedSources((previous) =>
            new Map(previous).set(key, { original, detail })
          );
          onSourceRefreshed?.(detail);
          setProbePhase('media');
        },
      });
      if (probeControllerRef.current !== controller) return;
      publish({ checkedAt: result.result.checkedAt, result: result.result });
    } catch (error) {
      if (
        controller.signal.aborted ||
        probeControllerRef.current !== controller ||
        (error instanceof SourceProbeError && error.code === 'aborted')
      )
        return;
      publish({
        checkedAt: Date.now(),
        error:
          error instanceof SourceProbeError
            ? error.message
            : '检测失败，请稍后重试',
      });
    } finally {
      if (probeControllerRef.current === controller) {
        probeControllerRef.current = null;
        setProbingKey(null);
      }
    }
  };

  const episodes = episodeOrder.slice(
    currentPage * safePageSize,
    (currentPage + 1) * safePageSize
  );
  const rows = candidates.map((source) => {
    const match = resolveEpisodeMatch(
      current || source,
      source,
      value - 1,
      requestedEpisodeTitle
    );
    const url =
      match.index === null ? null : getEpisodeUrl(source, match.index + 1);
    return { source, match, url };
  });
  const normalizedQuery = sourceQuery.trim().toLocaleLowerCase();
  const visibleRows = rows.filter(
    ({ source, url }) =>
      (!onlyAvailable ||
        Boolean(url) ||
        (source.source === currentSource && source.id === currentId)) &&
      (!normalizedQuery ||
        `${source.source_name} ${source.play_source || ''} ${source.year} ${
          source.title
        }`
          .toLocaleLowerCase()
          .includes(normalizedQuery))
  );
  const sourceLabels = useMemo(() => {
    const totals = new Map<string, number>();
    const seen = new Map<string, number>();
    const labels = new Map<string, string>();
    candidates.forEach((source) =>
      totals.set(source.source_name, (totals.get(source.source_name) || 0) + 1)
    );
    candidates.forEach((source) => {
      const ordinal = (seen.get(source.source_name) || 0) + 1;
      seen.set(source.source_name, ordinal);
      labels.set(
        sourceKey(source.source, source.id),
        (totals.get(source.source_name) || 0) > 1
          ? `${source.source_name}（候选 ${ordinal}）`
          : source.source_name
      );
    });
    return labels;
  }, [candidates]);

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-gray-200/80 bg-white/75 px-3 py-2 shadow-sm backdrop-blur dark:border-white/10 dark:bg-white/[0.035] sm:px-4'>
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
          <div className='grid grid-cols-[repeat(auto-fill,minmax(76px,1fr))] auto-rows-min content-start gap-2 overflow-y-auto min-h-0 h-full pb-4'>
            {episodes.map((episodeIndex) => (
              <button
                type='button'
                key={episodeIndex}
                onClick={() => onChange?.(episodeIndex)}
                aria-label={getEpisodeLabel(episodeSource, episodeIndex)}
                title={
                  getEpisodeUrl(episodeSource, episodeIndex + 1)
                    ? getEpisodeLabel(episodeSource, episodeIndex)
                    : `${getEpisodeLabel(episodeSource, episodeIndex)}（将尝试重新获取播放地址）`
                }
                aria-pressed={episodeIndex === value - 1}
                className={`min-h-[40px] break-words px-2 py-2 text-sm font-medium rounded-md transition-colors focus-visible:ring-2 focus-visible:ring-green-500 ${
                  episodeIndex === value - 1
                    ? 'bg-green-500 text-white shadow-lg shadow-green-500/25 dark:bg-green-600'
                    : 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-white/10 dark:text-gray-300 dark:hover:bg-white/20'
                }`}
              >
                {getEpisodeLabel(episodeSource, episodeIndex)}
              </button>
            ))}
          </div>
        </>
      )}

      {activeTab === 'sources' && (
        <div className='flex flex-col min-h-0 h-full mt-2'>
          {current &&
            ((current.play_groups?.length || 0) > 1 ||
              Boolean(
                current.play_groups?.length &&
                  !current.play_groups.some(
                    (group) => group.id === current.play_group_id
                  )
              )) &&
            onGroupChange && (
              <div className='mb-3 flex-shrink-0 rounded-lg border border-gray-300 p-2 dark:border-gray-700'>
                <p className='mb-2 text-xs font-medium text-gray-700 dark:text-gray-200'>
                  同站备用线路
                </p>
                <div className='flex flex-wrap gap-2'>
                  {current.play_groups?.map((group) => {
                    const projected = selectPlayGroup(current, group.id);
                    const match =
                      projected &&
                      resolveEpisodeMatch(
                        current,
                        projected,
                        value - 1,
                        requestedEpisodeTitle
                      );
                    const selected = current.play_group_id === group.id;
                    const available =
                      match?.index !== null && match?.index !== undefined;
                    return (
                      <button
                        key={group.id}
                        type='button'
                        aria-pressed={selected}
                        disabled={
                          selected ||
                          !available ||
                          current.source_state === 'archived'
                        }
                        title={
                          !available
                            ? '该线路无法确认当前集'
                            : `${group.episodes.length} 集`
                        }
                        onClick={() => onGroupChange(group.id)}
                        className='min-h-[40px] rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-800 focus-visible:ring-2 focus-visible:ring-green-500 disabled:opacity-50 dark:border-gray-600 dark:text-gray-100'
                      >
                        {group.name}
                        {selected ? ' · 当前' : !available ? ' · 缺少本集' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          <p className='flex-shrink-0 mb-2 text-xs text-gray-500 dark:text-gray-400'>
            可直接切换；手动检测会刷新本集地址并临时占用带宽。
          </p>
          {candidates.length > 0 && (
            <div className='flex-shrink-0 mb-2 space-y-2'>
              <input
                type='search'
                aria-label='筛选线路'
                placeholder='搜索线路名称或版本'
                value={sourceQuery}
                onChange={(event) => setSourceQuery(event.target.value)}
                className='w-full rounded-md border border-gray-300 bg-white/70 px-2 py-1.5 text-xs dark:border-gray-600 dark:bg-gray-900'
              />
              <div className='flex items-center justify-between gap-2 text-xs text-gray-600 dark:text-gray-300'>
                <label className='flex items-center gap-1.5'>
                  <input
                    type='checkbox'
                    checked={onlyAvailable}
                    onChange={(event) => setOnlyAvailable(event.target.checked)}
                    className='rounded border-gray-400 text-green-600 focus:ring-green-500'
                  />
                  仅显示有本集
                </label>
                <span>
                  {visibleRows.length} / {rows.length} 条
                </span>
              </div>
            </div>
          )}
          {sourceSearchLoading && (
            <p
              role='status'
              className='flex-shrink-0 pb-2 text-xs text-gray-600 dark:text-gray-300'
            >
              正在查找线路…
            </p>
          )}
          {sourceSearchError && (
            <p
              role='status'
              className='flex-shrink-0 pb-2 text-xs text-red-600 dark:text-red-400'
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
          {candidates.length > 0 && (
            <div className='flex-1 min-h-0 overflow-y-auto space-y-2 pb-3'>
              {visibleRows.length === 0 && (
                <p
                  role='status'
                  className='py-4 text-center text-xs text-gray-500'
                >
                  没有符合筛选条件的线路
                </p>
              )}
              {visibleRows.map(({ source, match, url }) => {
                const key = sourceKey(source.source, source.id);
                const sourceLabel = sourceLabels.get(key) || source.source_name;
                const isCurrentSource =
                  source.source === currentSource && source.id === currentId;
                const currentLabel =
                  currentState === 'failed'
                    ? '本集播放失败'
                    : currentState === 'committed'
                    ? '当前线路'
                    : currentState === 'attempting'
                    ? '正在尝试'
                    : '待播放线路';
                const observationKey =
                  match.index === null
                    ? null
                    : sourceObservationKey(source, match.index);
                const observation =
                  match.index === null
                    ? undefined
                    : getSourceProbeObservation(
                        observations,
                        source,
                        match.index
                      );
                const isProbing = probingKey === key;
                const scopedHealth = observationKey
                  ? sourceHealth?.get(observationKey)
                  : undefined;
                const knownHealth = scopedHealth || sourceHealth?.get(key);
                const health =
                  knownHealth &&
                  (scopedHealth ||
                    knownHealth.episodeNumber === undefined ||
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
                const failedCurrent =
                  isCurrentSource && currentState === 'failed';
                const status = isProbing
                  ? probePhase === 'refreshing'
                    ? '正在刷新本集地址…'
                    : '正在检测本集…'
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
                      failedCurrent
                        ? 'bg-red-500/5 border-red-500/40'
                        : isCurrentSource && currentState === 'committed'
                        ? 'bg-green-500/10 dark:bg-green-500/20 border-green-500/30'
                        : isCurrentSource && currentState === 'attempting'
                        ? 'bg-amber-500/5 border-amber-500/40'
                        : 'border-gray-300/50 dark:border-white/10'
                    }`}
                  >
                    <button
                      type='button'
                      disabled={isCurrentSource || !url || !onSourceChange}
                      aria-pressed={isCurrentSource}
                      aria-label={
                        isCurrentSource
                          ? `${currentLabel}：${sourceLabel}`
                          : `切换到 ${sourceLabel} 的本集`
                      }
                      onClick={() => {
                        cancelProbe();
                        onSourceChange?.(
                          source.source,
                          source.id,
                          source.title
                        );
                      }}
                      className='w-full text-left px-3 pt-2.5 pb-1 transition-colors enabled:hover:bg-gray-200/50 dark:enabled:hover:bg-white/10 disabled:cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-500'
                    >
                      <span className='block min-w-0 space-y-1'>
                        <span className='flex flex-wrap items-center justify-between gap-x-2 gap-y-1'>
                          <span className='font-medium text-sm text-gray-900 dark:text-gray-100'>
                            {sourceLabel}
                          </span>
                          {isCurrentSource && (
                            <span
                              className={`text-xs ${
                                failedCurrent
                                  ? 'text-red-600 dark:text-red-400'
                                  : currentState === 'committed'
                                  ? 'text-green-600 dark:text-green-400'
                                  : 'text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {currentLabel}
                            </span>
                          )}
                          {quality && quality !== '未知' && (
                            <span className='text-xs text-gray-600 dark:text-gray-300'>
                              {quality}
                            </span>
                          )}
                        </span>
                        <span className='flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600 dark:text-gray-300'>
                          {source.year && <span>{source.year}</span>}
                          <span>{source.episodes.length} 集</span>
                          {source.play_source && (
                            <span>{source.play_source}</span>
                          )}
                          <span>
                            {url
                              ? '有本集'
                              : match.reason === 'ambiguous'
                              ? '集名重复，无法对应'
                              : '缺少本集或集名不匹配'}
                          </span>
                        </span>
                        {source.title !== videoTitle &&
                          source.title !== current?.title && (
                            <span className='block text-xs text-gray-500'>
                              {source.title}
                            </span>
                          )}
                        {!isCurrentSource && url && !match.exact && (
                          <span className='block text-xs text-amber-700 dark:text-amber-400'>
                            集序对应，请核对版本
                          </span>
                        )}
                      </span>
                    </button>
                    <div className='px-3 pb-2.5 flex items-end gap-2'>
                      <div className='min-w-0 flex-1'>
                        <p
                          role='status'
                          className={`text-xs ${
                            hasError || failedCurrent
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
                              <time
                                dateTime={new Date(checkedAt).toISOString()}
                                title={new Date(checkedAt).toLocaleString(
                                  'zh-CN'
                                )}
                              >
                                {new Date(checkedAt).toLocaleTimeString(
                                  'zh-CN',
                                  {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                    second: '2-digit',
                                  }
                                )}
                              </time>
                            </p>
                          )}
                      </div>
                      {!isCurrentSource && url && (
                        <button
                          type='button'
                          onClick={() =>
                            isProbing
                              ? cancelProbe()
                              : match.index !== null &&
                                void handleProbe(source, match.index)
                          }
                          aria-label={
                            isProbing
                              ? `取消检测 ${sourceLabel}`
                              : `检测 ${sourceLabel} 的本集`
                          }
                          className='flex-shrink-0 text-xs px-2 py-1.5 rounded-md border border-gray-400/50 dark:border-gray-500 text-gray-700 dark:text-gray-300 hover:text-green-600 dark:hover:text-green-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-500'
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
            </div>
          )}
          {videoTitle && (
            <div className='flex-shrink-0 border-t border-gray-400/40 dark:border-gray-700'>
              <button
                type='button'
                onClick={() =>
                  router.push(`/search?q=${encodeURIComponent(videoTitle)}`)
                }
                className='w-full py-2 text-center text-xs text-gray-500 transition-colors hover:text-green-500 dark:text-gray-400 dark:hover:text-green-400'
              >
                影片匹配有误？点击去搜索
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default EpisodeSelector;
