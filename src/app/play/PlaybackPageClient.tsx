'use client';

import type Artplayer from 'artplayer';
import { Heart } from 'lucide-react';
import Image from 'next/image';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  deleteFavorite,
  flushPlayRecordWrites,
  generateStorageKey,
  isFavorited,
  loadPlayRecord,
  saveFavorite,
  savePlayRecord,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  formatPlaybackTime,
  installPlayerPresentation,
  playbackRateSetting,
  syncPlayerPresentation,
} from '@/lib/player/artplayer-presentation';
import { connectMediaSession } from '@/lib/player/media-session';
import {
  samePlaybackGroup,
  selectPlayGroup,
  selectRecordedPlayGroup,
  unavailablePlayGroup,
} from '@/lib/player/play-groups';
import {
  emptyPlaybackPageTimings,
  playbackEntryKey,
  PlaybackHistoryConflict,
  PlaybackHistoryState,
  readPlaybackEntry,
} from '@/lib/player/playback-entry';
import {
  getPlaybackPreferences,
  LONG_PRESS_RATES,
  usePlaybackPreferences,
} from '@/lib/player/preferences';
import {
  type SkipPreferences,
  readSkipPreferences,
  saveSkipPreferences,
  skipPreferenceKey,
} from '@/lib/player/skip-preferences';
import {
  type SourceProbeObservation,
  sourceObservationKey,
} from '@/lib/player/source-observations';
import {
  episodeIdentityKey,
  getEpisodeLabel,
  getEpisodeNavigation,
  getEpisodeOrder,
  getRecentSuccessfulSource,
  recordSuccessfulSource,
  resolveEpisodeMatch,
  resolveResumeEpisode,
  selectInitialSource,
  sourceKey,
} from '@/lib/player/source-selection';
import { mergeSearchResults, streamSearch } from '@/lib/search-stream';
import type { PlayRecord, SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';
import { usePlaybackSession } from '@/hooks/usePlaybackSession';
import { usePlaybackTracks } from '@/hooks/usePlaybackTracks';

import type { SourceHealth } from '@/components/EpisodeSelector';
import EpisodeSelector from '@/components/EpisodeSelector';
import PageLayout from '@/components/PageLayout';
import PlaybackOptions from '@/components/player/PlaybackOptions';
import PlaybackStatus, {
  type PlaybackNotice,
} from '@/components/player/PlaybackStatus';
import SourceDialog from '@/components/player/SourceDialog';

type Target = {
  detail: SearchResult;
  episode: number;
  episodeTitle?: string;
  time: number;
  paused: boolean;
  rate: number;
  volume: number;
  muted: boolean;
  duration?: number;
  reason?: 'initial' | 'episode' | 'episode-refresh' | 'source-switch' | 'retry' | 'return';
  episodeUrlRefreshAttempted?: boolean;
  quality?: { height: number; bitrate: number };
  generation: number;
  searchQuery?: string;
  requestedAt?: number;
  recordRevision?: number;
  completed?: boolean;
  completedAt?: number;
  completionSource?: 'ended' | 'manual';
  completedEpisodes?: number;
};

const normalize = (value: string) => value.replace(/\s+/g, '').toLowerCase();

class PlaybackSourceError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}
const archivedMessage = '这条线路已归档。当前进度已保留，请选择其他线路。';

async function fetchDetail(
  source: string,
  id: string,
  signal: AbortSignal,
  fresh = false
): Promise<SearchResult> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) controller.abort();
  const timeout = setTimeout(abort, 15000);
  try {
    const query = new URLSearchParams({ source, id });
    if (fresh) query.set('fresh', '1');
    const response = await fetch(`/api/detail?${query}`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new PlaybackSourceError(
        typeof error.code === 'string' ? error.code : 'DETAIL_UNAVAILABLE',
        response.status === 401
          ? '登录已失效，请重新登录'
          : error.code === 'SOURCE_ARCHIVED'
          ? archivedMessage
          : error.code === 'SOURCE_MISSING'
          ? '这条线路已不再提供详情。观看记录仍保留，请选择其他线路。'
          : '当前线路详情暂时不可用'
      );
    }
    const detail = (await response.json()) as SearchResult;
    if (
      detail?.source !== source ||
      String(detail.id) !== id ||
      !Array.isArray(detail.episodes) ||
      !detail.episodes.length
    )
      throw new Error('当前线路没有可确认的播放详情');
    return detail;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

export default function PlaybackPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const routeKey = playbackEntryKey(readPlaybackEntry(searchParams));
  const [initial, setInitial] = useState(() => readPlaybackEntry(searchParams));
  const observedRouteRef = useRef(routeKey);
  const internalRouteRef = useRef<string | null>(null);
  const navigationVersionRef = useRef(0);
  const { preferences, setPreferences } = usePlaybackPreferences();
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const playback = usePlaybackSession({ preference: preferences.mode });
  const [target, setTarget] = useState<Target | null>(null);
  const targetRef = useRef<Target | null>(null);
  const pendingInitialRef = useRef<Target | null>(null);
  const [pendingInitial, setPendingInitial] = useState<Target | null>(null);
  const allowedSourcesRef = useRef(new Set<string>());
  const [sourceConsent, setSourceConsent] = useState<Omit<
    Target,
    'generation'
  > | null>(null);
  const committedRef = useRef<Target | null>(null);
  const generationRef = useRef(0);
  const previousRef = useRef<Target | null>(null);
  const lastCheckpointRef = useRef<Target | null>(null);
  const [historyState, setHistoryState] = useState<PlaybackHistoryState>({
    status: 'idle',
  });
  const resumeCandidateRef = useRef<Target | null>(null);
  const revisionLookupRef = useRef<AbortController | null>(null);
  const conflictChoicesRef = useRef<{
    server: Target | null;
    local: Target | null;
  }>({ server: null, local: null });
  const [historyConflict, setHistoryConflict] =
    useState<PlaybackHistoryConflict | null>(null);
  const entryStartedAt = useRef(performance.now());
  const activeEntryKey = useRef<string | null>(null);
  const [timings, setTimings] = useState(emptyPlaybackPageTimings);
  const [canReturn, setCanReturn] = useState(false);
  const [notice, setNoticeState] = useState<PlaybackNotice | null>(null);
  const setNotice = useCallback(
    (
      message: string,
      kind: PlaybackNotice['kind'] = 'info',
      action?: PlaybackNotice['action']
    ) => {
      setNoticeState(message ? { message, kind, action } : null);
    },
    []
  );
  const [sources, setSources] = useState<SearchResult[]>([]);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(true);
  const [preparingTarget, setPreparingTarget] = useState(false);
  const preparationRef = useRef<AbortController | null>(null);
  const preparationVersion = useRef(0);
  const [revision, setRevision] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false);
  const [optionsDialogOpen, setOptionsDialogOpen] = useState(false);
  const [selectorTab, setSelectorTab] = useState<'episodes' | 'sources'>(
    'episodes'
  );
  const [probeMap, setProbeMap] = useState<
    ReadonlyMap<string, SourceProbeObservation>
  >(new Map());
  const [sourceHealth, setSourceHealth] = useState<Map<string, SourceHealth>>(
    new Map()
  );
  const [endState, setEndState] = useState<{
    generation: number;
    remaining: number | null;
  } | null>(null);
  const [skip, setSkip] = useState<SkipPreferences>({ intro: 0, outro: 0 });
  const [sourceSignal, setSourceSignal] = useState(0);
  const [favorited, setFavorited] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [longPressSpeed, setLongPressSpeed] = useState(2);
  const [longPressing, setLongPressing] = useState(false);
  const speedRef = useRef(2);
  const touchRef = useRef<{
    x: number;
    y: number;
    timer?: ReturnType<typeof setTimeout>;
    rate?: number;
    generation: number;
  } | null>(null);
  const artRef = useRef<Artplayer | null>(null);
  const [mediaBinding, setMediaBinding] = useState<{
    video: HTMLVideoElement;
    generation: number;
  } | null>(null);
  const presentationCleanupRef = useRef<(() => void) | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [overlayRoot, setOverlayRoot] = useState<HTMLElement | null>(null);
  const lastSaveRef = useRef(0);
  const nextEpisodeRef = useRef<() => void>(() => undefined);
  const endedRef = useRef<() => void>(() => undefined);
  const openPanelRef = useRef<(tab: 'episodes' | 'sources') => void>(
    () => undefined
  );
  const sessionRef = useRef(playback);
  const qualityMenuRef = useRef(false);
  const restoredQualityRef = useRef(0);
  const attachedGenerationRef = useRef(0);
  sessionRef.current = playback;
  const detail = target?.detail || pendingInitial?.detail;
  const episode = target?.episode ?? pendingInitial?.episode ?? 0;
  const title = detail?.title || initial.title;
  const tracks = usePlaybackTracks(
    mediaBinding?.video || null,
    mediaBinding?.generation || 0,
    playback.state.engine,
    preferences,
    setPreferences
  );
  const episodeNavigation = detail
    ? getEpisodeNavigation(detail, episode)
    : null;
  const currentEpisodeLabel = detail
    ? getEpisodeLabel(detail, episode)
    : `第 ${episode + 1} 集`;
  const currentSkipKey = detail ? skipPreferenceKey(detail) : '';

  useEffect(() => {
    setSkip(
      currentSkipKey
        ? readSkipPreferences(currentSkipKey)
        : { intro: 0, outro: 0 }
    );
  }, [currentSkipKey]);

  useEffect(() => {
    if (routeKey === observedRouteRef.current) return;
    if (
      routeKey !==
      playbackEntryKey(
        readPlaybackEntry(new URL(window.location.href).searchParams)
      )
    )
      return;
    observedRouteRef.current = routeKey;
    if (internalRouteRef.current === routeKey) {
      internalRouteRef.current = null;
      return;
    }
    internalRouteRef.current = null;
    ++navigationVersionRef.current;
    preparationRef.current?.abort();
    ++preparationVersion.current;
    setInitial(readPlaybackEntry(searchParams));
  }, [routeKey, searchParams]);

  const persist = useCallback(async (checkpoint: Target) => {
    const duration = checkpoint.duration || artRef.current?.duration || 0;
    if (
      !Number.isFinite(checkpoint.time) ||
      checkpoint.time < 0 ||
      !Number.isFinite(duration) ||
      duration <= 0
    )
      return;
    const data = checkpoint.detail;
    try {
      const record = {
        title: data.title,
        source_name: data.source_name,
        year: data.year,
        cover: data.poster,
        index: checkpoint.episode + 1,
        total_episodes: data.episodes.length,
        play_time: Math.floor(checkpoint.time),
        total_time: Math.floor(duration),
        save_time: Date.now(),
        search_title: checkpoint.searchQuery || '',
        episode_title: data.episode_titles?.[checkpoint.episode],
        episode_key:
          episodeIdentityKey(data.episode_titles?.[checkpoint.episode]) ||
          undefined,
        episode_identity_version: episodeIdentityKey(
          data.episode_titles?.[checkpoint.episode]
        )
          ? (1 as const)
          : undefined,
        play_source: data.play_source,
        play_group_id: data.play_group_id,
        revision: checkpoint.recordRevision,
        douban_id: data.douban_id,
        hidden_from_continue: false,
        ...(checkpoint.completed !== undefined
          ? {
              completed: checkpoint.completed,
              completed_at: checkpoint.completedAt,
              completion_source: checkpoint.completionSource,
              completed_episodes: checkpoint.completedEpisodes,
            }
          : {}),
      };
      if (checkpoint.recordRevision === undefined)
        await savePlayRecord(data.source, data.id, record, { localOnly: true });
      else await savePlayRecord(data.source, data.id, record);
    } catch {
      // A history write must never interrupt playback or a source switch.
    }
  }, []);

  const checkpoint = useCallback((): Target | null => {
    const current = targetRef.current;
    const art = artRef.current;
    if (
      !current ||
      !art ||
      committedRef.current?.generation !== current.generation
    )
      return null;
    const session = sessionRef.current;
    const intent = session.getPlaybackIntent();
    const lostMetadata =
      art.video.readyState === 0 &&
      ['loading', 'recovering', 'failed'].includes(session.status);
    const fallback =
      lastCheckpointRef.current?.generation === current.generation
        ? lastCheckpointRef.current
        : current;
    const saved = {
      ...current,
      time: lostMetadata ? fallback.time : art.currentTime || 0,
      paused: intent?.paused ?? art.video.paused,
      rate: intent?.playbackRate ?? art.video.playbackRate,
      volume: art.volume,
      muted: art.muted,
      duration: lostMetadata ? fallback.duration || 0 : art.duration,
      quality:
        session.selectedQuality >= 0
          ? session.levels.find(
              (level) => level.index === session.selectedQuality
            )
          : undefined,
    };
    if (
      saved.time >= 0 &&
      Number.isFinite(saved.duration) &&
      saved.duration > 0
    )
      lastCheckpointRef.current = saved;
    return saved;
  }, []);

  const saveProgress = useCallback(() => {
    const saved = checkpoint();
    if (saved) {
      lastSaveRef.current = Date.now();
      void persist(saved);
    }
  }, [checkpoint, persist]);

  const abortPreparation = useCallback(() => {
    preparationRef.current?.abort();
    preparationRef.current = null;
    return ++preparationVersion.current;
  }, []);

  const activate = useCallback(
    (next: Omit<Target, 'generation'>) => {
      abortPreparation();
      setPreparingTarget(false);
      const identity = sourceKey(next.detail.source, next.detail.id);
      if (next.detail.source_state === 'archived') {
        const pending = { ...next, generation: 0 };
        pendingInitialRef.current = pending;
        setPendingInitial(pending);
        setHistoryState({ status: 'loaded' });
        setInitialError(archivedMessage);
        setResolving(false);
        return;
      }
      if (
        next.detail.source_state === 'paused' &&
        !allowedSourcesRef.current.has(identity)
      ) {
        setSourceConsent(next);
        if (!targetRef.current) {
          const pending = { ...next, generation: 0 };
          pendingInitialRef.current = pending;
          setPendingInitial(pending);
        }
        setPreparingTarget(false);
        setResolving(false);
        return;
      }
      allowedSourcesRef.current.add(identity);
      setSourceConsent(null);
      revisionLookupRef.current?.abort();
      revisionLookupRef.current = null;
      const updated = { ...next, generation: ++generationRef.current };
      setEndState(null);
      if (updated.reason !== 'source-switch' && updated.reason !== 'return')
        setNotice('');
      targetRef.current = updated;
      pendingInitialRef.current = null;
      setPendingInitial(null);
      resumeCandidateRef.current = null;
      conflictChoicesRef.current = { server: null, local: null };
      setHistoryConflict(null);
      setHistoryState({ status: 'loaded' });
      setTarget(updated);
      setInitialError(null);
      setResolving(false);
      if (updated.recordRevision === undefined) {
        const controller = new AbortController();
        revisionLookupRef.current = controller;
        // An explicit episode/source choice owns its position. Read only the
        // server write baseline in parallel, without delaying media loading.
        void loadPlayRecord(updated.detail.source, updated.detail.id, {
          signal: controller.signal,
        })
          .then((result) => {
            if (
              controller.signal.aborted ||
              targetRef.current?.generation !== updated.generation
            )
              return;
            if (result.status === 'error') {
              setNotice(
                '观看记录暂时无法同步，当前进度会保存在本机。重新进入后可再次确认服务器记录。',
                'error'
              );
              return;
            }
            updated.recordRevision =
              result.status === 'empty' ? 0 : result.record?.revision || 0;
            // Mutate only this generation's write baseline, never its episode,
            // time or React target identity (which would remount the session).
            saveProgress();
          })
          .catch(() => {
            if (
              !controller.signal.aborted &&
              targetRef.current?.generation === updated.generation
            )
              setNotice(
                '观看记录暂时无法同步，当前进度会保存在本机。',
                'error'
              );
          })
          .finally(() => {
            if (revisionLookupRef.current === controller)
              revisionLookupRef.current = null;
          });
      }
    },
    [abortPreparation, saveProgress, setNotice]
  );

  const prepare = useCallback(
    async (
      candidate: Target,
      preservePosition: boolean,
      rememberPrevious: boolean
    ) => {
      const requestedAt = performance.now();
      setSourceConsent(null);
      setEndState(null);
      const version = abortPreparation();
      const controller = new AbortController();
      preparationRef.current = controller;
      const uncommitted = targetRef.current;
      if (
        uncommitted &&
        committedRef.current?.generation !== uncommitted.generation
      ) {
        // A superseded candidate must neither keep playing nor commit late readiness.
        targetRef.current = null;
        ++generationRef.current;
        pendingInitialRef.current = uncommitted;
        setPendingInitial(uncommitted);
        setTarget(null);
        sessionRef.current.destroy();
        revisionLookupRef.current?.abort();
        revisionLookupRef.current = null;
      }
      if (!targetRef.current) {
        pendingInitialRef.current = candidate;
        setPendingInitial(candidate);
      }
      resumeCandidateRef.current = null;
      conflictChoicesRef.current = { server: null, local: null };
      setHistoryConflict(null);
      setHistoryState({ status: 'idle' });
      const fromGeneration = targetRef.current?.generation;
      setPreparingTarget(true);
      setResolving(false);
      setInitialError(null);
      setTimings((previous) => ({
        ...previous,
        detailMs: null,
        playerModuleMs: null,
        operationToReadyMs: null,
      }));
      try {
        // Refresh at the moment of use: signed URLs in a long-lived page can expire.
        const received = await fetchDetail(
          candidate.detail.source,
          candidate.detail.id,
          controller.signal,
          true
        );
        if (controller.signal.aborted || version !== preparationVersion.current)
          return;
        setTimings((previous) => ({
          ...previous,
          detailMs: performance.now() - requestedAt,
        }));
        const fresh = selectPlayGroup(
          received,
          candidate.detail.play_group_id,
          candidate.detail.play_source
        );
        if (!fresh)
          throw new Error(
            '所选播放组已不可用。当前集数和进度已保留，请选择同站备用线路或其他来源。'
          );
        const match = resolveEpisodeMatch(
          candidate.detail,
          fresh,
          candidate.episode,
          candidate.episodeTitle
        );
        if (match.index === null)
          throw new Error(
            '这条线路已没有可确认的当前集，请选择其他集数或线路。'
          );
        const latest =
          targetRef.current?.generation === fromGeneration
            ? checkpoint()
            : null;
        if (latest) void persist(latest);
        if (rememberPrevious && latest) previousRef.current = latest;
        if (rememberPrevious) setCanReturn(Boolean(previousRef.current));
        const restore = preservePosition
          ? latest || previousRef.current || candidate
          : candidate;
        setSources((previous) => mergeSearchResults(previous, [fresh]));
        activate({
          ...candidate,
          ...restore,
          detail: fresh,
          episode: match.index,
          episodeTitle:
            fresh.episode_titles?.[match.index] || candidate.episodeTitle,
          time: preservePosition ? restore.time : candidate.time,
          quality: rememberPrevious ? undefined : candidate.quality,
          reason: candidate.reason,
          requestedAt,
          recordRevision: candidate.recordRevision,
        });
      } catch (error) {
        if (
          !controller.signal.aborted &&
          version === preparationVersion.current
        ) {
          const message =
            error instanceof Error ? error.message : '重新获取播放地址失败';
          if (
            error instanceof PlaybackSourceError &&
            error.code === 'SOURCE_ARCHIVED'
          ) {
            const saved = checkpoint();
            if (saved) void persist(saved);
          }
          setNotice(message, 'source');
          if (!targetRef.current) setInitialError(message);
        }
      } finally {
        if (version === preparationVersion.current) {
          preparationRef.current = null;
          setPreparingTarget(false);
        }
      }
    },
    [activate, checkpoint, persist, abortPreparation, setNotice]
  );

  useEffect(() => {
    const controller = new AbortController();
    const saved = checkpoint();
    if (saved) void persist(saved);
    if (targetRef.current) sessionRef.current.destroy();
    revisionLookupRef.current?.abort();
    revisionLookupRef.current = null;
    abortPreparation();
    targetRef.current = null;
    committedRef.current = null;
    pendingInitialRef.current = null;
    previousRef.current = null;
    lastCheckpointRef.current = null;
    resumeCandidateRef.current = null;
    conflictChoicesRef.current = { server: null, local: null };
    setHistoryConflict(null);
    setTarget(null);
    setPendingInitial(null);
    setSourceConsent(null);
    setCanReturn(false);
    setPreparingTarget(false);
    setSourceDialogOpen(false);
    setOptionsDialogOpen(false);
    setSelectorTab('episodes');
    setProbeMap(new Map());
    setSourceHealth(new Map());
    setEndState(null);
    setNotice('');
    setHistoryState({ status: 'idle' });
    const nextEntryKey = playbackEntryKey(initial);
    if (activeEntryKey.current !== nextEntryKey) {
      allowedSourcesRef.current.clear();
      entryStartedAt.current = performance.now();
      activeEntryKey.current = nextEntryKey;
    }
    setTimings(emptyPlaybackPageTimings());
    const initialSelectionVersion = preparationVersion.current;
    let active = true;
    let selected = false;
    let historyTimer: ReturnType<typeof setTimeout> | undefined;
    let collected: SearchResult[] = [];
    let resolvedTitle = '';
    const historyReads = new Map<
      string,
      {
        promise: ReturnType<typeof loadPlayRecord>;
        startedAt: number;
      }
    >();
    const isCurrentEntry = () =>
      active &&
      !controller.signal.aborted &&
      preparationVersion.current === initialSelectionVersion;
    const historyFor = (source: string, id: string) => {
      const key = sourceKey(source, id);
      let request = historyReads.get(key);
      if (!request) {
        request = {
          startedAt: performance.now(),
          promise: loadPlayRecord(source, id, {
            signal: controller.signal,
          }).catch(() => ({
            status: 'error' as const,
            message: '观看记录暂时读取失败，请重试或自行选择从头播放。',
          })),
        };
        historyReads.set(key, request);
      }
      return request;
    };
    setResolving(true);
    setInitialError(null);
    setSourceError(null);
    setSourceLoading(false);
    setSources([]);

    const choose = async (
      data: SearchResult,
      detailMs: number | null = null
    ) => {
      if (selected || !isCurrentEntry() || !data.episodes?.length) return;
      selected = true;
      if (initial.group) {
        const selectedGroup = selectPlayGroup(data, initial.group);
        data =
          selectedGroup ||
          unavailablePlayGroup(
            data,
            initial.group,
            undefined,
            Math.max(0, initial.episode - 1)
          );
      }
      const savedPreferences = getPlaybackPreferences();
      let candidate: Target = {
        detail: data,
        episode: Math.max(0, initial.episode - 1),
        episodeTitle: initial.episode
          ? data.episode_titles?.[initial.episode - 1]
          : undefined,
        time: 0,
        paused: false,
        rate: savedPreferences.rate,
        volume: savedPreferences.volume,
        muted: savedPreferences.muted,
        completed: initial.episode ? false : undefined,
        reason: 'initial',
        generation: 0,
        searchQuery: initial.query,
        requestedAt: entryStartedAt.current,
      };
      pendingInitialRef.current = candidate;
      setPendingInitial(candidate);
      setTimings((previous) => ({ ...previous, detailMs }));
      if (!initial.episode) {
        setResolving(false);
        setHistoryState({
          status: 'pending',
          message: '正在读取观看记录，确认续播位置…',
        });
        historyTimer = setTimeout(() => {
          if (isCurrentEntry())
            setHistoryState({
              status: 'pending',
              delayed: true,
              message:
                '观看记录读取较慢，可继续等待，或自行选择从本集开头播放。',
            });
        }, 1500);
        const lookup = historyFor(data.source, data.id);
        const result = await lookup.promise.catch(() => ({
          status: 'error' as const,
          message: '观看记录暂时读取失败，请重试或自行选择从头播放。',
        }));
        clearTimeout(historyTimer);
        if (!isCurrentEntry()) return;
        setTimings((previous) => ({
          ...previous,
          historyMs: performance.now() - lookup.startedAt,
        }));
        if (result.status === 'error') {
          setHistoryState({ status: 'error', message: result.message });
          return;
        }
        if (result.status === 'conflict') {
          const confirmedRevision = result.record?.revision || 0;
          const choice = (record: PlayRecord | null) => {
            if (!record)
              return { target: null, summary: '暂无记录', warning: undefined };
            const recordedDetail = selectRecordedPlayGroup(data, record);
            const match = recordedDetail
              ? resolveResumeEpisode(record, recordedDetail)
              : { index: null, confirmed: false };

            const seconds = Math.max(0, Math.floor(record.play_time || 0));
            const position = `${Math.floor(seconds / 60)}:${String(
              seconds % 60
            ).padStart(2, '0')}`;
            return {
              target:
                match.index === null
                  ? null
                  : {
                      ...candidate,
                      detail: recordedDetail || data,
                      episode: match.index,
                      episodeTitle:
                        recordedDetail?.episode_titles?.[match.index],
                      time: seconds,
                      recordRevision: confirmedRevision,
                      completed: record.completed,
                      completedAt: record.completed_at,
                      completionSource: record.completion_source,
                      completedEpisodes: record.completed_episodes,
                    },
              summary: `${
                record.episode_title || `第 ${record.index} 集`
              } · ${position} · 保存于 ${new Date(
                record.save_time
              ).toLocaleString()}`,
              warning:
                match.index === null
                  ? '当前线路无法唯一确认这一集，请选择其他线路或集数。'
                  : !match.confirmed
                  ? `旧记录只保存了集序，请核对当前第 ${
                      match.index + 1
                    } 集后再继续。`
                  : undefined,
            };
          };
          const server = choice(result.record);
          const local = choice(result.localRecord);
          conflictChoicesRef.current = {
            server: server.target,
            local: local.target,
          };
          setHistoryConflict({
            server: { summary: server.summary, warning: server.warning },
            local: { summary: local.summary, warning: local.warning },
          });
          candidate = {
            ...(server.target || local.target || candidate),
            time: 0,
            recordRevision: confirmedRevision,
          };
          pendingInitialRef.current = candidate;
          setPendingInitial(candidate);
          setHistoryState({ status: 'conflict', message: result.message });
          return;
        }
        setHistoryState({ status: 'loaded' });
        candidate.recordRevision =
          result.status === 'empty' ? 0 : result.record.revision || 0;
        if (result.status === 'found') {
          const recordedDetail = initial.group
            ? selectPlayGroup(data, initial.group)
            : selectRecordedPlayGroup(data, result.record);
          const match = recordedDetail
            ? resolveResumeEpisode(result.record, recordedDetail)
            : { index: null, confirmed: false };
          data =
            recordedDetail ||
            unavailablePlayGroup(
              data,
              result.record.play_group_id || initial.group,
              result.record.play_source,
              Math.max(0, result.record.index - 1),
              result.record.episode_title
            );
          candidate = {
            ...candidate,
            detail: data,
            episode: match.index ?? Math.max(0, result.record.index - 1),
            episodeTitle:
              match.index !== null
                ? data.episode_titles?.[match.index]
                : result.record.episode_title || result.record.episode_key,
            time: Math.max(0, result.record.play_time || 0),
            recordRevision: result.record.revision || 0,
            completed: result.record.completed,
            completedAt: result.record.completed_at,
            completionSource: result.record.completion_source,
            completedEpisodes: result.record.completed_episodes,
          };
          pendingInitialRef.current = candidate;
          setPendingInitial(candidate);
          if (match.index === null) {
            setInitialError(
              !recordedDetail
                ? '记录中的播放组已不可用。集数和进度尚未更改，请选择同站备用线路或其他来源。'
                : `当前线路无法确认记录中的${
                    result.record.episode_title ||
                    `第 ${result.record.index} 集`
                  }，请选择其他集数或线路。进度尚未更改。`
            );
            return;
          }
          if (!match.confirmed) {
            resumeCandidateRef.current = candidate;
            setHistoryState({
              status: 'loaded',
              needsConfirmation: true,
              message: `旧记录：${
                result.record.episode_title || `第 ${result.record.index} 集`
              } · ${formatPlaybackTime(result.record.play_time)}（${new Date(
                result.record.save_time
              ).toLocaleString()} 保存）。当前对应：${getEpisodeLabel(
                data,
                match.index
              )}。旧记录无法核对集身份，请确认后继续，或从这集开头播放。`,
            });
            return;
          }
        }
      }
      if (!data.episodes[candidate.episode]) {
        setInitialError(
          initial.group && !data.episodes.some(Boolean)
            ? '链接中的播放组已不可用，请选择同站备用线路或其他来源。'
            : `当前线路没有记录中的第 ${
                candidate.episode + 1
              } 集，请选择其他集数或线路。进度尚未更改。`
        );
        setResolving(false);
        return;
      }
      candidate.episodeTitle = data.episode_titles?.[candidate.episode];
      activate(candidate);
    };

    const retainUnavailableEntry = async (message: string) => {
      selected = true;
      const makeTarget = (record: PlayRecord | null): Target => {
        const episodeIndex = initial.episode
          ? initial.episode - 1
          : Math.max(0, (record?.index || 1) - 1);
        const count = Math.max(
          1,
          Math.min(
            Math.max(episodeIndex + 1, record?.total_episodes || 1),
            10000
          )
        );
        const labels = Array<string>(count).fill('');
        if (!initial.episode && record?.episode_title && episodeIndex < count)
          labels[episodeIndex] = record.episode_title;
        const preferences = getPlaybackPreferences();
        return {
          detail: {
            source: initial.source,
            id: initial.id,
            source_name: record?.source_name || '原线路',
            source_state: 'archived',
            title: initial.title || record?.title || '',
            year: initial.year || record?.year || '',
            poster: record?.cover || '',
            episodes: Array<string>(count).fill(''),
            episode_titles: labels,
            play_source: record?.play_source,
            play_group_id: record?.play_group_id,
          },
          episode: episodeIndex,
          episodeTitle: initial.episode ? undefined : record?.episode_title,
          time: initial.episode ? 0 : Math.max(0, record?.play_time || 0),
          duration: record?.total_time,
          paused: false,
          rate: preferences.rate,
          volume: preferences.volume,
          muted: preferences.muted,
          generation: 0,
          reason: 'initial',
          searchQuery: initial.query || record?.search_title,
        };
      };
      const initialTarget = makeTarget(null);
      pendingInitialRef.current = initialTarget;
      setPendingInitial(initialTarget);
      setInitialError(message);
      setResolving(false);
      setHistoryState({
        status: 'pending',
        message: '线路已停止提供详情，正在读取原来的集数和进度…',
      });
      const lookup = historyFor(initial.source, initial.id);
      const result = await lookup.promise;
      if (!isCurrentEntry()) return;
      setTimings((previous) => ({
        ...previous,
        historyMs: performance.now() - lookup.startedAt,
      }));
      if (result.status === 'error') {
        setHistoryState({
          status: 'error',
          message: `${message} 观看记录暂时读取失败，原记录尚未更改。`,
        });
        return;
      }
      if (!initial.query && !initial.title) {
        const saved =
          result.status === 'found'
            ? result.record
            : result.status === 'conflict'
            ? result.record || result.localRecord
            : null;
        if (saved?.title) {
          resolvedTitle = saved.title;
          void discover(saved.search_title || saved.title);
        }
      }
      if (result.status === 'conflict') {
        const describe = (record: PlayRecord | null) =>
          record
            ? {
                summary: `${
                  record.episode_title || `第 ${record.index} 集`
                } · ${formatPlaybackTime(record.play_time)}`,
                warning: '确认此位置后，可选择其他线路继续。',
              }
            : { summary: '暂无记录' };
        conflictChoicesRef.current = {
          server: result.record ? makeTarget(result.record) : null,
          local: makeTarget(result.localRecord),
        };
        setHistoryConflict({
          server: describe(result.record),
          local: describe(result.localRecord),
        });
        setHistoryState({
          status: 'conflict',
          message:
            '原线路已归档，服务器与本机进度存在差异。请确认要保留的位置，再选择其他线路。',
        });
        return;
      }
      const preserved = makeTarget(
        result.status === 'found' ? result.record : null
      );
      pendingInitialRef.current = preserved;
      setPendingInitial(preserved);
      setHistoryState({ status: 'loaded' });
      setInitialError(
        `${message}${
          result.status === 'found'
            ? ` 已保留${getEpisodeLabel(
                preserved.detail,
                preserved.episode
              )} · ${formatPlaybackTime(preserved.time)}。`
            : ''
        }`
      );
    };

    const matchesEntry = (item: SearchResult) => {
      const wantedTitle =
        initial.title ||
        resolvedTitle ||
        targetRef.current?.detail.title ||
        initial.query;
      return Boolean(
        item.episodes?.length &&
          (!wantedTitle || normalize(item.title) === normalize(wantedTitle)) &&
          (!initial.year || item.year === initial.year)
      );
    };
    const discover = async (query: string) => {
      if (!query.trim()) return;
      setSourceLoading(true);
      try {
        const result = await streamSearch(query, controller.signal, (batch) => {
          if (!active) return;
          const matches = batch.filter(matchesEntry);
          collected = mergeSearchResults(collected, matches);
          setSources((previous) => mergeSearchResults(previous, matches));
          if (!selected) {
            const candidate = selectInitialSource(collected, {
              title: initial.title || initial.query || query,
              year: initial.year,
              episodeNumber: initial.episode || 1,
            });
            if (candidate) void choose(candidate);
          }
        });
        if (active && result.outcome === 'unavailable')
          setSourceError(
            '来源服务暂时不可用，请稍后重试；这不代表影片没有资源。'
          );
        else if (active && result.partial)
          setSourceError('部分线路暂未返回，已显示收到的可用线路。');
      } catch (error) {
        if (active && !controller.signal.aborted)
          setSourceError(
            error instanceof Error ? error.message : '其他线路暂时未返回'
          );
      } finally {
        if (active) setSourceLoading(false);
      }
    };

    void (async () => {
      try {
        const explicit = initial.source && initial.id && !initial.aggregate;
        const recent = !explicit
          ? getRecentSuccessfulSource({
              title: initial.title || initial.query,
              year: initial.year,
              episodeNumber: initial.episode || undefined,
            })
          : undefined;
        const preferred = [
          ...(explicit ? [{ source: initial.source, id: initial.id }] : []),
          ...(recent ? [recent] : []),
          ...(!explicit && initial.source && initial.id
            ? [{ source: initial.source, id: initial.id }]
            : []),
        ].filter(
          (item, index, list) =>
            list.findIndex(
              (other) => other.source === item.source && other.id === item.id
            ) === index
        );
        for (const candidate of preferred) {
          if (!isCurrentEntry()) break;
          const startedAt = performance.now();
          if (!initial.episode) historyFor(candidate.source, candidate.id);
          try {
            const data = await fetchDetail(
              candidate.source,
              candidate.id,
              controller.signal
            );
            if (!active) return;
            if (
              !explicit &&
              (data.source_state === 'paused' ||
                data.source_state === 'archived' ||
                !matchesEntry(data) ||
                (initial.episode && !data.episodes[initial.episode - 1]))
            )
              continue;
            resolvedTitle = data.title;
            setSources((previous) => mergeSearchResults(previous, [data]));
            const rememberedGroup =
              !explicit &&
              'playGroupId' in candidate &&
              typeof candidate.playGroupId === 'string'
                ? selectPlayGroup(data, candidate.playGroupId)
                : data;
            if (!rememberedGroup) continue;
            void choose(rememberedGroup, performance.now() - startedAt);
            break;
          } catch (error) {
            if (controller.signal.aborted) return;
            if (
              explicit &&
              error instanceof PlaybackSourceError &&
              ['SOURCE_ARCHIVED', 'SOURCE_MISSING'].includes(error.code)
            ) {
              void retainUnavailableEntry(error.message);
              break;
            }
            if (!initial.title && !initial.query) throw error;
          }
        }
        await discover(
          initial.query ||
            initial.title ||
            resolvedTitle ||
            targetRef.current?.detail.title ||
            ''
        );
        if (!selected && isCurrentEntry())
          throw new Error(
            '暂未找到可播放的匹配结果，可重试或返回搜索选择其他内容'
          );
      } catch (error) {
        if (isCurrentEntry()) {
          setInitialError(
            error instanceof Error ? error.message : '获取播放地址失败'
          );
          setResolving(false);
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(historyTimer);
    };
  }, [
    activate,
    initial,
    revision,
    abortPreparation,
    checkpoint,
    persist,
    setNotice,
  ]);

  const changeEpisode = useCallback(
    (index: number) => {
      const current = targetRef.current || pendingInitialRef.current;
      if (
        !current ||
        index < 0 ||
        index >= current.detail.episodes.length ||
        (index === current.episode && Boolean(targetRef.current))
      )
        return;
      // The current detail already contains the selected episode URL. Do not
      // block an in-page episode change on another upstream detail request:
      // activate the cached URL immediately and let the media session report
      // whether it is still fresh. If a signed URL has expired, the normal
      // retry action refreshes detail before trying again.
      const saved = checkpoint();
      if (saved) void persist(saved);
      previousRef.current = null;
      setCanReturn(false);
      setNotice('');
      setSourceDialogOpen(false);
      const candidate: Target = {
        ...(saved || current),
        episode: index,
        episodeTitle: current.detail.episode_titles?.[index],
        time: 0,
        paused: false,
        completed: false,
        reason: 'episode',
        episodeUrlRefreshAttempted: false,
        requestedAt: performance.now(),
      };
      const cachedUrl = current.detail.episodes[index];
      if (typeof cachedUrl !== 'string' || !cachedUrl.trim()) {
        void prepare(
          { ...candidate, reason: 'episode-refresh', episodeUrlRefreshAttempted: true },
          false,
          false
        );
        return;
      }
      activate(candidate);
    },
    [activate, checkpoint, persist, prepare, setNotice]
  );
  nextEpisodeRef.current = () => {
    const current = targetRef.current || pendingInitialRef.current;
    if (!current) return;
    const next = getEpisodeNavigation(
      current.detail,
      current.episode
    ).nextIndex;
    if (next !== null) changeEpisode(next);
  };

  endedRef.current = () => {
    const current = targetRef.current;
    if (
      !current ||
      preparationRef.current ||
      committedRef.current?.generation !== current.generation ||
      attachedGenerationRef.current !== current.generation
    )
      return;
    const saved = checkpoint();
    const order = getEpisodeOrder(current.detail);
    const last = order[order.length - 1] === current.episode;
    if (saved && last) {
      current.completed = true;
      current.completedAt = Date.now();
      current.completionSource = 'ended';
      current.completedEpisodes = current.detail.episodes.length;
      void persist({
        ...saved,
        completed: true,
        completedAt: current.completedAt,
        completionSource: 'ended',
        completedEpisodes: current.completedEpisodes,
      });
    } else if (saved) void persist(saved);
    const next = getEpisodeNavigation(
      current.detail,
      current.episode
    ).nextIndex;
    setEndState({
      generation: current.generation,
      remaining: preferencesRef.current.autoNext && next !== null ? 5 : null,
    });
  };

  useEffect(() => {
    if (
      !endState ||
      endState.generation !== target?.generation ||
      endState.remaining === null
    )
      return;
    if (!preferences.autoNext) {
      setEndState((previous) =>
        previous ? { ...previous, remaining: null } : null
      );
      return;
    }
    if (endState.remaining <= 0) {
      setEndState(null);
      nextEpisodeRef.current();
      return;
    }
    const timer = setTimeout(
      () =>
        setEndState((previous) =>
          previous &&
          previous.generation === endState.generation &&
          previous.remaining !== null
            ? { ...previous, remaining: previous.remaining - 1 }
            : previous
        ),
      1000
    );
    return () => clearTimeout(timer);
  }, [endState, target?.generation, preferences.autoNext]);

  const changeSource = useCallback(
    (source: string, id: string) => {
      const next = sources.find(
        (item) => item.source === source && item.id === id
      );
      if (!next) return;
      const current = targetRef.current ||
        pendingInitialRef.current || {
          detail: next,
          episode: Math.max(0, initial.episode - 1),
          time: 0,
          paused: false,
          rate: preferencesRef.current.rate,
          volume: preferencesRef.current.volume,
          muted: preferencesRef.current.muted,
          generation: 0,
        };
      const match = resolveEpisodeMatch(
        current.detail,
        next,
        current.episode,
        current.episodeTitle
      );
      if (match.index === null) {
        setNotice(
          '这条线路没有可确认的当前集，请选择其他线路或先选择集数。',
          'error'
        );
        return;
      }
      const saved = checkpoint();
      const restore = saved || previousRef.current || current;
      setNotice(
        `正在尝试${next.source_name}，将保留当前进度。不同线路版本可能有偏差${
          match.exact ? '。' : '，请核对集序。'
        }`,
        'source'
      );
      setSourceDialogOpen(false);
      void prepare(
        {
          ...restore,
          detail: next,
          episode: match.index,
          episodeTitle:
            next.episode_titles?.[match.index] || current.episodeTitle,
          reason: 'source-switch',
          searchQuery: current.searchQuery || initial.query,
          recordRevision: undefined,
        },
        true,
        true
      );
    },
    [prepare, checkpoint, sources, initial.episode, initial.query, setNotice]
  );

  const changeGroup = useCallback(
    (groupId: string) => {
      const current = targetRef.current || pendingInitialRef.current;
      if (!current || current.detail.play_group_id === groupId) return;
      const selected = selectPlayGroup(current.detail, groupId);
      if (!selected) return;
      const match = resolveEpisodeMatch(
        current.detail,
        selected,
        current.episode,
        current.episodeTitle
      );
      if (match.index === null) {
        setNotice('这条同站线路没有可确认的当前集，请选择其他线路。', 'error');
        return;
      }
      const saved = checkpoint() || current;
      setSourceDialogOpen(false);
      setNotice(
        `正在尝试同站线路 ${
          selected.play_source || '默认线路'
        }，将保留当前进度。${match.exact ? '' : '请核对集序。'}`,
        'source'
      );
      void prepare(
        {
          ...saved,
          detail: selected,
          episode: match.index,
          episodeTitle:
            selected.episode_titles?.[match.index] || current.episodeTitle,
          reason: 'source-switch',
        },
        true,
        true
      );
    },
    [checkpoint, prepare, setNotice]
  );

  const returnToPrevious = useCallback(() => {
    if (!previousRef.current) return;
    const saved = previousRef.current;
    setNotice('正在返回原线路，并恢复切换前的位置。', 'source');
    void prepare({ ...saved, reason: 'return' }, false, false);
  }, [prepare, setNotice]);

  useEffect(() => {
    if (!target || !containerRef.current) return;
    let active = true;
    let detach: (() => void) | undefined;
    const selected = target;
    const selectedNavigation = navigationVersionRef.current;
    void (async () => {
      const moduleStartedAt = performance.now();
      const { default: Art } = await import('artplayer');
      if (
        !active ||
        navigationVersionRef.current !== selectedNavigation ||
        targetRef.current?.generation !== selected.generation ||
        !containerRef.current
      )
        return;
      setTimings((previous) => ({
        ...previous,
        playerModuleMs: performance.now() - moduleStartedAt,
      }));
      let art = artRef.current;
      if (!art) {
        Art.RECONNECT_TIME_MAX = 0; // The session owns recovery; no second retry loop.
        Art.USE_RAF = true;
        art = new Art({
          container: containerRef.current,
          url: selected.detail.episodes[selected.episode],
          type: 'm3u8',
          customType: { m3u8: () => undefined }, // The session is the sole media loader.
          poster: selected.detail.poster,
          volume: selected.volume,
          autoplay: false,
          isLive: false,
          pip: true,
          autoSize: false,
          autoMini: preferencesRef.current.autoMini,
          setting: true,
          loop: false,
          flip: true,
          playbackRate: false,
          settings: [playbackRateSetting(() => artRef.current)],
          fullscreen: true,
          fullscreenWeb: true,
          mutex: true,
          playsInline: true,
          autoPlayback: false,
          airplay: true,
          theme: '#22c55e',
          lang: 'zh-cn',
          hotkey: false,
          fastForward: false,
          autoOrientation: true,
          lock: true,
          controls: [
            {
              name: 'next-episode',
              position: 'left',
              index: 13,
              html: '下一集',
              tooltip: '播放下一集',
              click: () => nextEpisodeRef.current(),
            },
            {
              name: 'viewing-episodes',
              position: 'right',
              index: 5,
              html: '选集',
              tooltip: '选择集数',
              click: () => openPanelRef.current('episodes'),
            },
            {
              name: 'viewing-sources',
              position: 'right',
              index: 6,
              html: '线路',
              tooltip: '切换线路',
              click: () => openPanelRef.current('sources'),
            },
            {
              name: 'viewing-options',
              position: 'right',
              index: 7,
              html: '更多',
              tooltip: '更多播放设置',
              click: () => setOptionsDialogOpen(true),
            },
          ],
        });
        // Disable ArtPlayer's delayed error notice/reconnect policy as well.
        // The session listens directly on the media element and owns recovery.
        art.off('video:error');
        artRef.current = art;
        presentationCleanupRef.current = installPlayerPresentation(
          art,
          () => sessionRef.current.status,
          () => preferencesRef.current.autoMini
        );
        const overlay = document.createElement('div');
        overlay.className = 'absolute inset-0 pointer-events-none z-40';
        art.template.$player.appendChild(overlay);
        setOverlayRoot(overlay);
        art.on('video:pause', saveProgress);
        art.on('video:ended', () => endedRef.current());
        art.on('video:volumechange', () => {
          const current = artRef.current;
          if (current)
            setPreferences({ volume: current.volume, muted: current.muted });
        });
        art.on('video:ratechange', () => {
          const current = artRef.current;
          if (current && touchRef.current?.rate === undefined)
            setPreferences({ rate: current.playbackRate });
        });
        art.on('video:play', () => setEndState(null));
        art.on('video:seeking', () => {
          setEndState(null);
          const current = targetRef.current;
          const player = artRef.current;
          if (
            current &&
            player &&
            current.completed &&
            player.currentTime < player.duration - 1
          )
            current.completed = false;
        });
        art.on('video:timeupdate', () => {
          checkpoint();
          if (Date.now() - lastSaveRef.current >= 10000) saveProgress();
        });
      }
      art.title = `${selected.detail.title} · ${getEpisodeLabel(
        selected.detail,
        selected.episode
      )}`;
      art.poster = selected.detail.poster;
      art.volume = selected.volume;
      art.muted = selected.muted;
      art.video.disableRemotePlayback = false;
      art.option.url = selected.detail.episodes[selected.episode];
      attachedGenerationRef.current = selected.generation;
      detach = sessionRef.current.attach(
        art.video,
        selected.detail.episodes[selected.episode],
        {
          startTime: selected.time,
          paused: selected.paused,
          playbackRate: selected.rate,
          onReady: () => {
            if (
              !active ||
              navigationVersionRef.current !== selectedNavigation ||
              targetRef.current?.generation !== selected.generation
            )
              return;
            const liveEntryKey = playbackEntryKey(
              readPlaybackEntry(new URL(window.location.href).searchParams)
            );
            if (
              liveEntryKey !== observedRouteRef.current &&
              liveEntryKey !== internalRouteRef.current
            )
              return;
            committedRef.current = selected;
            if (
              previousRef.current &&
              samePlaybackGroup(previousRef.current.detail, selected.detail)
            ) {
              previousRef.current = null;
              setCanReturn(false);
            }
            const readyAt = performance.now();
            setTimings((previous) => ({
              ...previous,
              entryToReadyMs:
                previous.entryToReadyMs ?? readyAt - entryStartedAt.current,
              operationToReadyMs:
                readyAt - (selected.requestedAt ?? entryStartedAt.current),
            }));
            if (artRef.current) {
              artRef.current.loading.show = false;
              artRef.current.mask.show =
                sessionRef.current.getPlaybackIntent()?.paused ??
                selected.paused;
            }
            if (selected.reason === 'source-switch')
              setNotice(
                `已切换到${selected.detail.source_name}，已尝试从原位置继续。不同版本可能有偏差。`,
                'success'
              );
            else if (selected.reason === 'return') {
              previousRef.current = null;
              setCanReturn(false);
              setNotice('已返回原线路的切换前位置。', 'success');
            } else if (selected.reason === 'retry')
              setNotice('已重新获取地址并恢复播放。', 'success');
            recordSuccessfulSource({
              source: selected.detail.source,
              id: selected.detail.id,
              title: selected.detail.title,
              year: selected.detail.year,
              episodeNumber: selected.episode + 1,
              playGroupId: selected.detail.play_group_id,
            });
            const url = new URL(window.location.href);
            url.searchParams.set('source', selected.detail.source);
            url.searchParams.set('id', selected.detail.id);
            url.searchParams.set('title', selected.detail.title);
            url.searchParams.set('year', selected.detail.year || '');
            url.searchParams.delete('prefer');
            if (selected.detail.play_group_id)
              url.searchParams.set('group', selected.detail.play_group_id);
            else url.searchParams.delete('group');
            // History remains the resume source; an explicit episode link is respected on entry only.
            url.searchParams.delete('episode');
            internalRouteRef.current = playbackEntryKey(
              readPlaybackEntry(url.searchParams)
            );
            window.history.replaceState(
              window.history.state,
              '',
              url.toString()
            );
            saveProgress();
          },
          onFailure: () => {
            if (targetRef.current?.generation !== selected.generation) return;
            if (artRef.current)
              syncPlayerPresentation(artRef.current, 'failed');
            // Episode URLs may be signed and can expire while the page is open.
            // Refresh the detail once, then let the normal session failure UI
            // handle a second failure instead of entering an automatic retry loop.
            if (
              selected.reason === 'episode' &&
              !selected.episodeUrlRefreshAttempted
            )
              void prepare(
                {
                  ...selected,
                  reason: 'episode-refresh',
                  episodeUrlRefreshAttempted: true,
                },
                false,
                false
              );
          },
        }
      );
      setMediaBinding({ video: art.video, generation: selected.generation });
    })().catch(() => {
      if (active) setInitialError('播放器初始化失败，请重试');
    });
    return () => {
      active = false;
      detach?.();
      setMediaBinding((previous) =>
        previous?.generation === selected.generation ? null : previous
      );
      if (attachedGenerationRef.current === selected.generation)
        attachedGenerationRef.current = 0;
    };
  }, [target, saveProgress, checkpoint, setNotice, setPreferences, prepare]);

  useEffect(() => {
    const art = artRef.current;
    if (!art) return;
    syncPlayerPresentation(art, playback.status);
  }, [playback.status, overlayRoot]);

  useEffect(() => {
    const art = artRef.current;
    if (!art) return;
    art.option.autoMini =
      preferences.autoMini &&
      document.pictureInPictureElement !== art.video &&
      (art.video as HTMLVideoElement & { webkitPresentationMode?: string })
        .webkitPresentationMode !== 'picture-in-picture';
    if (!preferences.autoMini && art.mini) art.mini = false;
  }, [preferences.autoMini, overlayRoot]);

  useEffect(() => {
    const art = artRef.current;
    if (!art || !detail) return;
    const navigation = getEpisodeNavigation(detail, episode);
    const next = art.template.$player.querySelector<HTMLElement>(
      '.art-control-next-episode'
    );
    if (next) {
      next.style.display = navigation.nextIndex === null ? 'none' : '';
      next.setAttribute(
        'aria-label',
        navigation.nextLabel
          ? `播放下一集：${navigation.nextLabel}`
          : '没有下一集'
      );
    }
    return connectMediaSession(art.video, {
      title: detail.title,
      episode: getEpisodeLabel(detail, episode),
      artwork: processImageUrl(detail.poster),
      play: () => {
        sessionRef.current.setPaused(false);
        if (sessionRef.current.status !== 'failed')
          void art.play().catch(() => undefined);
      },
      pause: () => sessionRef.current.setPaused(true),
      previous:
        navigation.previousIndex !== null
          ? () => {
              if (navigation.previousIndex !== null)
                changeEpisode(navigation.previousIndex);
            }
          : undefined,
      next:
        navigation.nextIndex !== null
          ? () => nextEpisodeRef.current()
          : undefined,
    });
  }, [detail, episode, target?.generation, overlayRoot, changeEpisode]);

  useEffect(() => {
    const art = artRef.current;
    const { levels, selectedQuality, setQuality } = sessionRef.current;
    if (!art || !target || attachedGenerationRef.current !== target.generation)
      return;
    if (levels.length < 2) {
      if (qualityMenuRef.current) art.setting.remove('stream-quality');
      qualityMenuRef.current = false;
      return;
    }
    const setting = {
      name: 'stream-quality',
      html: '画质',
      tooltip:
        selectedQuality === -1
          ? '自动'
          : levels.find((level) => level.index === selectedQuality)?.label ||
            '自动',
      selector: [
        { html: '自动', value: -1, default: selectedQuality === -1 },
        ...levels.map((level) => ({
          html: level.label,
          value: level.index,
          default: selectedQuality === level.index,
        })),
      ],
      onSelect(item: { value: number; html: string }) {
        sessionRef.current.setQuality(item.value);
        return item.html;
      },
    };
    if (qualityMenuRef.current) art.setting.update(setting);
    else {
      art.setting.add(setting);
      qualityMenuRef.current = true;
    }
    if (target?.quality && restoredQualityRef.current !== target.generation) {
      restoredQualityRef.current = target.generation;
      const matching = levels.find(
        (level) =>
          level.height === target.quality?.height &&
          level.bitrate === target.quality?.bitrate
      );
      if (matching) setQuality(matching.index);
    }
  }, [playback.levels, playback.selectedQuality, playback.setQuality, target]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        saveProgress();
        flushPlayRecordWrites({ keepalive: true });
      }
    };
    const onPageHide = () => {
      saveProgress();
      flushPlayRecordWrites({ keepalive: true });
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      const latest = checkpoint();
      const saved =
        latest && Number.isFinite(latest.duration) && (latest.duration || 0) > 0
          ? latest
          : lastCheckpointRef.current;
      if (saved) void persist(saved);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      sessionRef.current.destroy();
      revisionLookupRef.current?.abort();
      revisionLookupRef.current = null;
      abortPreparation();
      presentationCleanupRef.current?.();
      presentationCleanupRef.current = null;
      artRef.current?.destroy();
      artRef.current = null;
    };
  }, [saveProgress, checkpoint, persist, abortPreparation]);

  useEffect(() => {
    let active = true;
    if (detail)
      void isFavorited(detail.source, detail.id)
        .then((value) => {
          if (active) setFavorited(value);
        })
        .catch(() => undefined);
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (favorites: Record<string, unknown>) => {
        if (detail && active)
          setFavorited(
            Boolean(favorites[generateStorageKey(detail.source, detail.id)])
          );
      }
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [detail]);

  const toggleFavorite = async () => {
    if (!detail || favoriteBusy) return;
    setFavoriteBusy(true);
    try {
      if (favorited) await deleteFavorite(detail.source, detail.id);
      else
        await saveFavorite(detail.source, detail.id, {
          title: detail.title,
          source_name: detail.source_name,
          year: detail.year,
          cover: detail.poster,
          total_episodes: detail.episodes.length,
          save_time: Date.now(),
          search_title: initial.query,
        });
      setFavorited(!favorited);
    } catch {
      setNotice('收藏保存失败，请稍后重试。', 'error', {
        label: '重试收藏',
        run: () => {
          void toggleFavorite();
        },
      });
    } finally {
      setFavoriteBusy(false);
    }
  };

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem('longPressSeekSpeed'));
      if (LONG_PRESS_RATES.includes(saved)) {
        speedRef.current = saved;
        setLongPressSpeed(saved);
      }
    } catch {
      /* local storage may be disabled */
    }
  }, []);

  const stopLongPress = useCallback(() => {
    const touch = touchRef.current;
    if (touch?.timer) clearTimeout(touch.timer);
    if (
      touch?.rate &&
      targetRef.current?.generation === touch.generation &&
      artRef.current
    )
      artRef.current.playbackRate = touch.rate;
    touchRef.current = null;
    setLongPressing(false);
  }, []);
  useEffect(() => {
    stopLongPress();
    return stopLongPress;
  }, [target?.generation, stopLongPress]);
  useEffect(() => {
    if (
      ['paused', 'ended', 'failed'].includes(playback.status) ||
      sourceDialogOpen ||
      optionsDialogOpen
    )
      stopLongPress();
    if (optionsDialogOpen)
      setEndState((previous) =>
        previous ? { ...previous, remaining: null } : null
      );
  }, [playback.status, sourceDialogOpen, optionsDialogOpen, stopLongPress]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const art = artRef.current;
      const element = event.target as HTMLElement | null;
      if (
        event.key === 'Escape' &&
        art &&
        !event.defaultPrevented &&
        !sourceDialogOpen &&
        !optionsDialogOpen &&
        art.fullscreenWeb
      ) {
        event.preventDefault();
        art.fullscreenWeb = false;
        return;
      }
      if (
        !art ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        sourceDialogOpen ||
        optionsDialogOpen ||
        !(
          element &&
          (art.template.$player.contains(element) ||
            element === containerRef.current)
        ) ||
        element?.closest(
          'input,textarea,select,button,a,[contenteditable="true"],[role="dialog"],[role="menu"],[role="slider"],[role="button"],.art-setting,.art-contextmenu'
        )
      )
        return;
      if (event.key === ' ') {
        if (art.video.paused) void art.play().catch(() => undefined);
        else art.pause();
      } else if (event.key === 'ArrowLeft')
        art.seek = Math.max(0, art.currentTime - 10);
      else if (event.key === 'ArrowRight')
        art.seek = Math.min(art.duration || 0, art.currentTime + 10);
      else if (event.key === 'ArrowUp')
        art.volume = Math.min(1, art.volume + 0.1);
      else if (event.key === 'ArrowDown')
        art.volume = Math.max(0, art.volume - 0.1);
      else if (event.key.toLowerCase() === 'f')
        art.fullscreen = !art.fullscreen;
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [sourceDialogOpen, optionsDialogOpen]);

  useEffect(() => {
    if (
      detail &&
      target &&
      attachedGenerationRef.current === target.generation &&
      ((committedRef.current?.generation === target.generation &&
        playback.state.ready) ||
        playback.status === 'failed')
    ) {
      const key = sourceObservationKey(detail, episode);
      if (!key) return;
      const observation: SourceHealth = {
        status:
          playback.status === 'failed'
            ? 'failed'
            : ['buffering', 'recovering'].includes(playback.status)
            ? 'buffering'
            : playback.state.ready
            ? 'playing'
            : 'healthy',
        checkedAt: Date.now(),
        episodeNumber: episode + 1,
        message:
          playback.status === 'failed'
            ? playback.state.error || '当前线路播放失败'
            : ['buffering', 'recovering'].includes(playback.status)
            ? '本集正在缓冲或恢复'
            : playback.status === 'paused'
            ? '本集已暂停'
            : '本集播放数据',
        quality: playback.levels.find(
          (level) => level.index === playback.metrics.currentLevel
        )?.label,
      };
      setSourceHealth((previous) => {
        const old = previous.get(key);
        if (
          old?.status === observation.status &&
          old.message === observation.message &&
          old.quality === observation.quality
        )
          return previous;
        const next = new Map(previous);
        next.set(key, observation);
        while (next.size > 80) {
          const oldest = next.keys().next().value;
          if (oldest === undefined) break;
          next.delete(oldest);
        }
        return next;
      });
    }
  }, [
    detail,
    episode,
    playback.status,
    playback.state.ready,
    playback.state.error,
    playback.metrics.currentLevel,
    playback.levels,
    target,
  ]);

  const openPanel = (tab: 'episodes' | 'sources') => {
    setEndState((previous) =>
      previous ? { ...previous, remaining: null } : null
    );
    setSelectorTab(tab);
    setOptionsDialogOpen(false);
    if (tab === 'sources') setSourceSignal((signal) => signal + 1);
    setSourceDialogOpen(true);
  };
  openPanelRef.current = openPanel;
  const openSources = () => openPanel('sources');
  const retryPlayback = (automaticQuality = false) => {
    const current =
      checkpoint() || targetRef.current || pendingInitialRef.current;
    if (!current) {
      setRevision((value) => value + 1);
      return;
    }
    void prepare(
      {
        ...current,
        reason: 'retry',
        quality: automaticQuality ? undefined : current.quality,
      },
      true,
      false
    );
  };
  const cancelPreparation = () => {
    abortPreparation();
    setPreparingTarget(false);
    if (targetRef.current) setNotice('已取消切换，继续当前线路。');
    else setInitialError('已取消加载。请选择线路或返回原线路继续播放。');
  };
  const startWithoutHistory = () => {
    const candidate = pendingInitialRef.current;
    if (!candidate?.detail.episodes[candidate.episode]) return;
    activate({
      ...candidate,
      time: 0,
      completed: false,
      requestedAt: performance.now(),
      episodeTitle: candidate.detail.episode_titles?.[candidate.episode],
    });
  };
  const confirmHistory = () => {
    const candidate = resumeCandidateRef.current;
    if (candidate) activate({ ...candidate, requestedAt: performance.now() });
  };
  const sourcesPanel = (dialog = false) => (
    <EpisodeSelector
      totalEpisodes={detail?.episodes.length || 0}
      value={episode + 1}
      onChange={changeEpisode}
      onSourceChange={changeSource}
      onGroupChange={changeGroup}
      currentSource={detail?.source || ''}
      currentId={detail?.id || ''}
      currentState={
        target && playback.status === 'failed'
          ? 'failed'
          : target
          ? committedRef.current?.generation === target.generation
            ? 'committed'
            : 'attempting'
          : 'pending'
      }
      currentVideo={detail}
      requestedEpisodeTitle={
        target?.episodeTitle || pendingInitial?.episodeTitle
      }
      videoTitle={title}
      availableSources={sources}
      sourceSearchLoading={sourceLoading}
      sourceSearchError={sourceError}
      sourceHealth={sourceHealth}
      activeTab={selectorTab}
      onTabChange={setSelectorTab}
      probeMap={probeMap}
      onProbeChange={(key, observation) =>
        setProbeMap((previous) => new Map(previous).set(key, observation))
      }
      onSourceRefreshed={(fresh) =>
        setSources((previous) => mergeSearchResults(previous, [fresh]))
      }
      openSourcesSignal={
        dialog && selectorTab === 'sources' ? sourceSignal + 1 : 0
      }
    />
  );
  const status = historyState.status === 'conflict' ? null : sourceConsent ? (
    <div className='pointer-events-auto absolute inset-0 z-40 flex items-center justify-center bg-black/75 p-5 text-white'>
      <section
        role='region'
        aria-label='线路暂停推荐'
        className='max-w-md rounded-xl bg-black/80 p-5 text-center'
      >
        <p className='mb-4'>
          这条线路已暂停推荐。你可以继续尝试，或选择其他线路。
        </p>
        <p className='mb-4 text-sm text-gray-300'>
          {sourceConsent.detail.source_name} ·{' '}
          {getEpisodeLabel(sourceConsent.detail, sourceConsent.episode)}
          {sourceConsent.time > 0
            ? ` · ${formatPlaybackTime(sourceConsent.time)}`
            : ''}
        </p>
        <div className='flex flex-wrap justify-center gap-3'>
          <button
            type='button'
            className='rounded-lg bg-green-600 px-4 py-2 focus-visible:ring-2 focus-visible:ring-white'
            onClick={() => {
              const candidate = sourceConsent;
              allowedSourcesRef.current.add(
                sourceKey(candidate.detail.source, candidate.detail.id)
              );
              setSourceConsent(null);
              void prepare(
                { ...candidate, generation: 0 },
                candidate.reason === 'source-switch',
                candidate.reason === 'source-switch'
              );
            }}
          >
            继续此线路
          </button>
          <button
            type='button'
            className='rounded-lg bg-white/15 px-4 py-2 focus-visible:ring-2 focus-visible:ring-white'
            onClick={openSources}
          >
            选择其他线路
          </button>
          {target && (
            <button
              type='button'
              className='rounded-lg px-3 py-2 underline focus-visible:ring-2 focus-visible:ring-white'
              onClick={() => setSourceConsent(null)}
            >
              保留当前线路
            </button>
          )}
        </div>
      </section>
    </div>
  ) : (
    <PlaybackStatus
      playback={playback}
      resolving={resolving || preparingTarget}
      initialError={initialError}
      history={historyState}
      historyConflict={historyConflict}
      onServerHistory={
        conflictChoicesRef.current.server
          ? () => {
              const candidate = conflictChoicesRef.current.server;
              if (candidate)
                activate({ ...candidate, requestedAt: performance.now() });
            }
          : undefined
      }
      onLocalHistory={
        conflictChoicesRef.current.local
          ? () => {
              const candidate = conflictChoicesRef.current.local;
              if (candidate)
                activate({ ...candidate, requestedAt: performance.now() });
            }
          : undefined
      }
      onStartWithoutHistory={
        pendingInitial?.detail.episodes[pendingInitial.episode]
          ? startWithoutHistory
          : undefined
      }
      onConfirmHistory={
        historyState.needsConfirmation ? confirmHistory : undefined
      }
      onRetryHistory={() => setRevision((value) => value + 1)}
      sessionKey={`${playbackEntryKey(initial)}:${
        target?.generation ??
        `pending:${detail?.source || ''}:${detail?.id || ''}:${episode}`
      }`}
      timings={timings}
      retry={() => retryPlayback()}
      onAutoQuality={() =>
        playback.status === 'failed'
          ? retryPlayback(true)
          : playback.setQuality(-1)
      }
      onCancelPreparation={preparingTarget ? cancelPreparation : undefined}
      onSources={openSources}
      onReturn={canReturn ? returnToPrevious : undefined}
      diagnostics={preferences.diagnostics}
      playbackRate={artRef.current?.video.playbackRate || 1}
      onDiagnosticsChange={(diagnostics) => setPreferences({ diagnostics })}
      notice={notice}
      onDismissNotice={() => setNotice('')}
      restartLabel={`从${currentEpisodeLabel}开头播放`}
      onRestart={() => {
        if (target) {
          const saved = checkpoint();
          if (saved) void persist(saved);
          void prepare(
            { ...target, time: 0, completed: false, reason: 'retry' },
            false,
            false
          );
        }
      }}
    />
  );

  return (
    <PageLayout activePath='/play'>
      <div className='mx-auto flex w-full max-w-[1800px] flex-col gap-3 px-3 py-2.5 sm:gap-4 sm:px-5 sm:py-4 lg:gap-5 lg:px-8 2xl:px-12'>
        <header className='flex items-center justify-between gap-3 rounded-xl border border-gray-200/70 bg-white/75 px-3 py-2 shadow-sm backdrop-blur sm:rounded-2xl sm:px-4 sm:py-3 dark:border-white/10 dark:bg-white/[0.035]'>
          <div className='min-w-0'>
            <h1 className='truncate text-lg font-semibold tracking-tight text-gray-950 dark:text-gray-100 sm:text-xl'>
              {title || '准备播放'}
              {!!detail && detail.episodes.length > 1 && (
                <span className='font-medium text-gray-500 dark:text-gray-400'>
                  {' '}
                  · {detail.episode_titles?.[episode] || `第 ${episode + 1} 集`}
                </span>
              )}
            </h1>
            <p className='mt-1 truncate text-xs text-gray-500 dark:text-gray-400'>
              {detail
                ? [detail.year, detail.type_name, detail.source_name].filter(Boolean).join(' · ')
                : '正在准备播放内容'}
            </p>
          </div>
          <button
            type='button'
            aria-expanded={!collapsed}
            aria-controls='episode-panel'
            onClick={() => setCollapsed(!collapsed)}
            className='hidden shrink-0 rounded-xl border border-gray-200 px-3 py-2 text-sm font-medium transition-colors hover:border-green-500 hover:text-green-600 focus-visible:ring-2 focus-visible:ring-green-500 dark:border-white/15 dark:hover:text-green-400 lg:block'
          >
            {collapsed ? '显示播放列表' : '隐藏播放列表'}
          </button>
        </header>
        <div className='grid min-h-0 grid-cols-1 gap-4 lg:h-[min(72vh,820px)] lg:min-h-[520px] lg:grid-cols-[minmax(0,1fr)_minmax(310px,360px)] lg:gap-5'>
          <div className='relative aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-black/10 lg:aspect-auto lg:h-full lg:max-h-none'>
            <div
              ref={containerRef}
              className='h-full w-full'
              onPointerDown={(event) => {
                if (
                  !(event.target as HTMLElement).closest(
                    'button,input,select,a,[role="button"],[role="slider"]'
                  )
                )
                  artRef.current?.template.$player.focus();
              }}
              onTouchStart={(event) => {
                if (
                  event.touches.length !== 1 ||
                  !artRef.current ||
                  artRef.current.isLock ||
                  !artRef.current.playing ||
                  (event.target as HTMLElement).closest(
                    'button,.art-bottom,.art-setting'
                  )
                )
                  return;
                const point = event.touches[0];
                // Long-press fast-forward is available across the whole video
                // surface, not just the rightmost 30% of the frame.
                stopLongPress();
                const touch = {
                  x: point.clientX,
                  y: point.clientY,
                  generation: targetRef.current?.generation || 0,
                } as NonNullable<typeof touchRef.current>;
                touchRef.current = touch;
                touch.timer = setTimeout(() => {
                  const currentTouch = touchRef.current;
                  const player = artRef.current;
                  if (
                    currentTouch === touch &&
                    player &&
                    !player.isLock &&
                    player.playing &&
                    targetRef.current?.generation === touch.generation
                  ) {
                    touch.rate = player.playbackRate;
                    player.playbackRate = speedRef.current;
                    setLongPressing(true);
                  }
                }, 500);
              }}
              onTouchMove={(event) => {
                const touch = touchRef.current;
                const point = event.touches[0];
                if (
                  touch &&
                  point &&
                  (Math.abs(point.clientX - touch.x) > 10 ||
                    Math.abs(point.clientY - touch.y) > 10)
                )
                  stopLongPress();
              }}
              onTouchEnd={stopLongPress}
              onTouchCancel={stopLongPress}
              onContextMenu={(event) => {
                // Android Chrome otherwise opens its native media context menu
                // on a long press before the user can use the fast-forward gesture.
                event.preventDefault();
              }}
              style={{
                WebkitTouchCallout: 'none',
                WebkitUserSelect: 'none',
                userSelect: 'none',
              }}
            />
            {overlayRoot
              ? createPortal(
                  <>
                    {status}
                    {endState &&
                      target &&
                      endState.generation === target.generation &&
                      playback.status === 'ended' &&
                      !preparingTarget && (
                        <div className='pointer-events-auto absolute inset-0 flex items-center justify-center bg-black/75 p-4 pb-14'>
                          <div className='max-h-full max-w-md overflow-y-auto rounded-xl bg-black/80 p-4 text-center text-white'>
                            <p role='status' className='mb-3'>
                              {episodeNavigation?.nextLabel
                                ? `本集已结束，下一集：${episodeNavigation.nextLabel}`
                                : episodeNavigation?.missingNext
                                ? '下一集暂缺，可选择其他集数或线路'
                                : detail?.episodes.length === 1
                                ? '本片已播放结束'
                                : '已看完当前线路提供的集数'}
                            </p>
                            {endState.remaining !== null && (
                              <p className='mb-3 text-sm'>
                                {endState.remaining} 秒后继续播放
                              </p>
                            )}
                            <div className='flex flex-wrap justify-center gap-2'>
                              {episodeNavigation?.nextIndex !== null &&
                                episodeNavigation?.nextIndex !== undefined && (
                                  <button
                                    type='button'
                                    className='rounded-lg bg-green-600 px-3 py-2 focus-visible:ring-2'
                                    onClick={() => nextEpisodeRef.current()}
                                  >
                                    立即播放下一集
                                  </button>
                                )}
                              {endState.remaining !== null && (
                                <button
                                  type='button'
                                  className='rounded-lg bg-white/15 px-3 py-2 focus-visible:ring-2'
                                  onClick={() =>
                                    setEndState((previous) =>
                                      previous
                                        ? { ...previous, remaining: null }
                                        : null
                                    )
                                  }
                                >
                                  取消连播
                                </button>
                              )}
                              <button
                                type='button'
                                className='rounded-lg bg-white/15 px-3 py-2 focus-visible:ring-2'
                                onClick={() => {
                                  if (target)
                                    void prepare(
                                      {
                                        ...target,
                                        time: 0,
                                        paused: false,
                                        completed: false,
                                        reason: 'retry',
                                      },
                                      false,
                                      false
                                    );
                                }}
                              >
                                重新播放本集
                              </button>
                              <button
                                type='button'
                                className='rounded-lg bg-white/15 px-3 py-2 focus-visible:ring-2'
                                onClick={() => openPanel('episodes')}
                              >
                                回到选集
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    {playback.state.ready &&
                      ['playing', 'paused'].includes(playback.status) &&
                      artRef.current && (
                        <div className='pointer-events-auto absolute bottom-16 right-3 flex gap-2 text-sm text-white'>
                          {skip.intro > 0 &&
                            playback.metrics.currentTime < skip.intro &&
                            skip.intro < artRef.current.duration && (
                              <button
                                type='button'
                                className='rounded-lg bg-black/75 px-3 py-2 focus-visible:ring-2'
                                onClick={() => {
                                  if (artRef.current)
                                    artRef.current.seek = skip.intro;
                                }}
                              >
                                跳过片头
                              </button>
                            )}
                          {skip.outro > 0 &&
                            artRef.current.duration > skip.outro &&
                            artRef.current.duration -
                              playback.metrics.currentTime <=
                              skip.outro && (
                              <button
                                type='button'
                                className='rounded-lg bg-black/75 px-3 py-2 focus-visible:ring-2'
                                onClick={() => {
                                  if (artRef.current)
                                    artRef.current.seek =
                                      artRef.current.duration;
                                }}
                              >
                                跳过片尾
                              </button>
                            )}
                        </div>
                      )}
                    {longPressing && (
                      <div className='absolute inset-0 flex items-center justify-center text-3xl font-semibold text-green-400'>
                        {longPressSpeed}× 快进
                      </div>
                    )}
                  </>,
                  overlayRoot
                )
              : status}
          </div>
          <div
            id='episode-panel'
            className={`hidden min-h-0 overflow-hidden lg:block lg:h-full ${
              collapsed ? 'lg:hidden' : ''
            }`}
          >
            {sourcesPanel()}
          </div>
        </div>
        <div className='grid grid-cols-3 gap-2 lg:hidden'>
          <button type='button' onClick={() => openPanel('episodes')} className='flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border border-gray-200/80 bg-white/75 px-2 py-2 text-sm font-medium text-gray-800 shadow-sm hover:border-green-500 hover:text-green-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 dark:border-white/10 dark:bg-white/[0.035] dark:text-gray-100'>
            <span aria-hidden='true' className='text-lg'>☷</span>
            <span>选集</span>
            <span className='text-[11px] font-normal text-gray-500 dark:text-gray-400'>{detail?.episodes.length ? `${episode + 1} / ${detail.episodes.length} 集` : '集数'}</span>
          </button>
          <button type='button' onClick={openSources} className='flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border border-gray-200/80 bg-white/75 px-2 py-2 text-sm font-medium text-gray-800 shadow-sm hover:border-green-500 hover:text-green-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 dark:border-white/10 dark:bg-white/[0.035] dark:text-gray-100'>
            <span aria-hidden='true' className='text-lg'>⇄</span>
            <span>换源</span>
            <span className='text-[11px] font-normal text-gray-500 dark:text-gray-400'>{sources.length} 条线路</span>
          </button>
          <button type='button' onClick={() => setOptionsDialogOpen(true)} className='flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border border-gray-200/80 bg-white/75 px-2 py-2 text-sm font-medium text-gray-800 shadow-sm hover:border-green-500 hover:text-green-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 dark:border-white/10 dark:bg-white/[0.035] dark:text-gray-100'>
            <span aria-hidden='true' className='text-lg'>⚙</span>
            <span>设置</span>
            <span className='text-[11px] font-normal text-gray-500 dark:text-gray-400'>{preferences.rate}× · {playback.levels.find((level) => level.index === playback.metrics.currentLevel)?.label || '自动'}</span>
          </button>
        </div>
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200/70 bg-white/70 px-4 py-2.5 shadow-sm dark:border-white/10 dark:bg-white/[0.025]'>
          <div className='flex min-w-0 items-center gap-2 text-sm text-gray-600 dark:text-gray-300'>
            <span className='font-medium text-gray-900 dark:text-gray-100'>画质</span>
            <span className='truncate'>{playback.levels.find((level) => level.index === playback.metrics.currentLevel)?.label || playback.levels[0]?.label || '自动'}</span>
            <span className='hidden text-gray-300 dark:text-gray-700 sm:inline'>·</span>
            <span className='hidden sm:inline'>{preferences.rate}× 倍速</span>
          </div>
          <div className='flex shrink-0 items-center gap-2'>
            <button type='button' onClick={() => setOptionsDialogOpen(true)} className='rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium transition-colors hover:border-green-500 hover:text-green-600 focus-visible:ring-2 focus-visible:ring-green-500 dark:border-white/15 dark:hover:text-green-400'>播放设置</button>
            <button type='button' onClick={() => setPreferences({ diagnostics: !preferences.diagnostics })} aria-expanded={preferences.diagnostics} className={`rounded-lg px-3 py-2 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-green-500 ${preferences.diagnostics ? 'bg-green-500/10 text-green-700 dark:text-green-400' : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'}`}>诊断</button>
          </div>
        </div>
        <details className='group rounded-xl border border-gray-200/80 bg-white/60 px-4 py-2 text-sm dark:border-white/10 dark:bg-white/[0.025]'>
          <summary className='flex cursor-pointer list-none items-center justify-between gap-3 py-1 font-medium text-gray-600 marker:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 dark:text-gray-300'>
            更多播放选项
            <span className='text-xs text-gray-400 transition-transform group-open:rotate-180'>⌄</span>
          </summary>
          <div className='flex flex-wrap items-center gap-4 text-sm text-gray-600 dark:text-gray-300'>
          <label className='flex items-center gap-2'>
            播放偏好
            <select
              aria-label='播放偏好'
              value={preferences.mode}
              onChange={(event) =>
                setPreferences({
                  mode: event.target.value as 'smooth' | 'quality',
                })
              }
              className='rounded-lg border-gray-300 bg-white py-1 text-sm dark:border-gray-700 dark:bg-gray-900'
            >
              <option value='smooth'>流畅优先</option>
              <option value='quality'>画质优先</option>
            </select>
          </label>
          <label className='flex items-center gap-2'>
            画质
            {playback.levels.length > 1 ? (
              <select
                aria-label='画质选择'
                value={playback.selectedQuality}
                onChange={(event) =>
                  playback.setQuality(Number(event.target.value))
                }
                className='rounded-lg border-gray-300 bg-white py-1 text-sm dark:border-gray-700 dark:bg-gray-900'
              >
                <option value={-1}>
                  自动
                  {playback.levels.find(
                    (level) => level.index === playback.metrics.currentLevel
                  )?.label
                    ? ` · ${
                        playback.levels.find(
                          (level) =>
                            level.index === playback.metrics.currentLevel
                        )?.label
                      }`
                    : ''}
                </option>
                {playback.levels.map((level) => (
                  <option key={level.index} value={level.index}>
                    {level.label}
                  </option>
                ))}
              </select>
            ) : (
              <span>
                {playback.levels[0]?.label || '原始画质'}
                {playback.levels.length === 1
                  ? ' · 此线路仅提供一种画质'
                  : playback.state.engine === 'native'
                  ? ' · 浏览器自动管理'
                  : ''}
              </span>
            )}
          </label>
          <label className='flex items-center gap-2'>
            长按快进
            <select
              aria-label='长按快进倍速'
              value={longPressSpeed}
              onChange={(event) => {
                const value = Number(event.target.value);
                speedRef.current = value;
                setLongPressSpeed(value);
                try {
                  localStorage.setItem('longPressSeekSpeed', String(value));
                } catch {
                  /* unavailable */
                }
              }}
              className='rounded-lg border-gray-300 bg-white py-1 text-sm dark:border-gray-700 dark:bg-gray-900'
            >
              {LONG_PRESS_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
          </label>
          {playback.selectedQuality !== -1 &&
            ['buffering', 'recovering'].includes(playback.status) && (
              <button
                type='button'
                className='text-green-600 underline dark:text-green-400'
                onClick={() => playback.setQuality(-1)}
              >
                切回自动画质以减少缓冲
              </button>
            )}
          </div>
        </details>
        {initialError && !target && (
          <button
            type='button'
            className='self-start text-green-600 underline dark:text-green-400'
            onClick={() =>
              title
                ? router.push(`/search?q=${encodeURIComponent(title)}`)
                : router.back()
            }
          >
            返回搜索
          </button>
        )}
        {!!detail && (
          <div className='grid gap-6 py-3 md:grid-cols-4'>
            <div className='hidden md:block'>
              <Image
                src={processImageUrl(detail.poster)}
                alt={detail.title}
                width={384}
                height={576}
                className='aspect-[2/3] w-full rounded-xl object-cover'
              />
            </div>
            <div className='md:col-span-3'>
              <h2 className='flex items-center gap-3 text-2xl font-semibold'>
                {detail.title}
                <button
                  type='button'
                  aria-label={favorited ? '取消收藏' : '收藏影片'}
                  aria-pressed={favorited}
                  disabled={favoriteBusy}
                  onClick={toggleFavorite}
                  className='rounded-lg p-2 focus-visible:ring-2 focus-visible:ring-green-500'
                >
                  <Heart
                    className={`h-6 w-6 ${
                      favorited ? 'fill-red-500 text-red-500' : ''
                    }`}
                  />
                </button>
              </h2>
              <div className='my-3 flex flex-wrap gap-3 text-sm text-gray-500 dark:text-gray-400'>
                <span>{detail.year}</span>
                <span>{detail.source_name}</span>
                <span>{detail.type_name}</span>
                <span>{detail.class}</span>
              </div>
              <details className='group mt-3'>
                <summary className='cursor-pointer list-none text-sm font-medium text-gray-600 marker:hidden hover:text-green-600 dark:text-gray-300 dark:hover:text-green-400'>
                  剧情简介 <span className='ml-1 text-xs text-gray-400 group-open:hidden'>展开</span><span className='ml-1 hidden text-xs text-gray-400 group-open:inline'>收起</span>
                </summary>
                <p className='mt-2 whitespace-pre-line text-sm leading-7 text-gray-600 dark:text-gray-300'>
                  {detail.desc}
                </p>
              </details>
            </div>
          </div>
        )}
      </div>
      {historyState.status === 'conflict' && historyConflict && (
        <SourceDialog
          title='恢复观看进度'
          dismissible={false}
          onClose={() => setNotice('请选择服务器记录或本机记录后继续播放。', 'info')}
        >
          <div className='min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pb-2'>
            <p className='text-sm leading-6 text-gray-600 dark:text-gray-300'>服务器与本机保存的位置不同。请选择希望继续的位置；选择前不会覆盖任何一方的记录。</p>
            <section className='rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-white/10 dark:bg-white/[0.045]'>
              <h3 className='text-sm font-semibold'>服务器记录</h3>
              <p className='mt-2 text-base font-semibold'>{historyConflict.server.summary}</p>
              {historyConflict.server.warning && <p className='mt-2 text-xs leading-5 text-amber-700 dark:text-amber-300'>{historyConflict.server.warning}</p>}
              {conflictChoicesRef.current.server && (
                <button type='button' className='mt-3 min-h-11 w-full rounded-lg bg-green-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500' onClick={() => {
                  const candidate = conflictChoicesRef.current.server;
                  if (candidate) activate({ ...candidate, requestedAt: performance.now() });
                }}>按服务器记录继续</button>
              )}
            </section>
            <section className='rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-white/10 dark:bg-white/[0.045]'>
              <h3 className='text-sm font-semibold'>本机未同步记录</h3>
              <p className='mt-2 text-base font-semibold'>{historyConflict.local.summary}</p>
              {historyConflict.local.warning && <p className='mt-2 text-xs leading-5 text-amber-700 dark:text-amber-300'>{historyConflict.local.warning}</p>}
              {conflictChoicesRef.current.local && (
                <button type='button' className='mt-3 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-800 hover:border-green-500 dark:border-white/15 dark:bg-white/5 dark:text-gray-100' onClick={() => {
                  const candidate = conflictChoicesRef.current.local;
                  if (candidate) activate({ ...candidate, requestedAt: performance.now() });
                }}>按本机位置继续</button>
              )}
            </section>
            <button type='button' className='min-h-11 w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm text-gray-700 hover:border-green-500 dark:border-white/15 dark:text-gray-200' onClick={() => setRevision((value) => value + 1)}>重新读取观看记录</button>
          </div>
        </SourceDialog>
      )}
      {sourceDialogOpen && (
        <SourceDialog
          title={selectorTab === 'episodes' ? '选择集数' : '选择其他线路'}
          onClose={() => setSourceDialogOpen(false)}
        >
          <p className='mb-3 text-sm text-gray-500 dark:text-gray-400'>
            切换线路会尝试保留当前集和进度。不同版本可能有偏差；没有当前集的线路不会自动跳到第一集。
          </p>
          {notice && (
            <p
              role='status'
              className='mb-3 text-sm text-amber-700 dark:text-amber-300'
            >
              {notice.message}
            </p>
          )}
          <div className='flex min-h-0 flex-1 flex-col'>{sourcesPanel(true)}</div>
        </SourceDialog>
      )}
      {optionsDialogOpen && (
        <SourceDialog
          title='播放设置'
          onClose={() => setOptionsDialogOpen(false)}
        >
          <PlaybackOptions
            preferences={preferences}
            onPreferences={setPreferences}
            onRate={(rate) => {
              stopLongPress();
              setPreferences({ rate });
              if (artRef.current) artRef.current.playbackRate = rate;
            }}
            onVolume={(volume, muted) => {
              setPreferences({ volume, muted });
              if (artRef.current) {
                artRef.current.volume = volume;
                artRef.current.muted = muted;
              }
            }}
            tracks={tracks}
            onEpisodes={() => openPanel('episodes')}
            onSources={openSources}
            levels={playback.levels}
            quality={playback.selectedQuality}
            onQuality={playback.setQuality}
            onWebFullscreen={() => {
              setOptionsDialogOpen(false);
              if (artRef.current)
                artRef.current.fullscreenWeb = !artRef.current.fullscreenWeb;
            }}
            onPip={
              artRef.current &&
              (document.pictureInPictureEnabled ||
                (
                  artRef.current.video as HTMLVideoElement & {
                    webkitSupportsPresentationMode?: (mode: string) => boolean;
                  }
                ).webkitSupportsPresentationMode?.('picture-in-picture'))
                ? () => {
                    const video = artRef.current?.video;
                    if (!video) return;
                    setOptionsDialogOpen(false);
                    if (document.pictureInPictureElement)
                      void document
                        .exitPictureInPicture()
                        .catch(() =>
                          setNotice(
                            '暂时无法退出画中画，请使用浏览器控件。',
                            'error'
                          )
                        );
                    else if (video.requestPictureInPicture) {
                      if (artRef.current) artRef.current.state = 'pip';
                      void video
                        .requestPictureInPicture()
                        .catch(() =>
                          setNotice(
                            '视频准备好后才能进入画中画，请稍后再试。',
                            'error'
                          )
                        );
                    } else if (artRef.current)
                      artRef.current.pip = !artRef.current.pip;
                  }
                : undefined
            }
            skip={skip}
            onSkip={(value) => {
              if (currentSkipKey)
                setSkip(saveSkipPreferences(currentSkipKey, value));
            }}
          />
        </SourceDialog>
      )}
    </PageLayout>
  );
}
