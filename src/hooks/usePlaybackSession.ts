'use client';

import Hls, { ErrorData, Fragment } from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  classifyHlsError,
  createHlsConfig,
  restartHlsNetwork,
} from '@/lib/player/hls';
import {
  emptyPlaybackMetrics,
  getContinuousBufferSeconds,
  measureFragment,
  readFrameCounters,
  RecoveryBudget,
} from '@/lib/player/metrics';
import {
  PlaybackAttachOptions,
  PlaybackFailure,
  PlaybackIntent,
  PlaybackLevel,
  PlaybackMetrics,
  PlaybackSessionOptions,
  PlaybackState,
} from '@/lib/player/types';

type FrameVideo = Omit<
  HTMLVideoElement,
  'requestVideoFrameCallback' | 'cancelVideoFrameCallback'
> & {
  requestVideoFrameCallback?: (
    callback: (now: number, metadata: { mediaTime: number }) => void
  ) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

interface ActiveSession {
  video: HTMLVideoElement;
  url: string;
  options: PlaybackAttachOptions;
  paused: boolean;
  target: number;
  hls: Hls | null;
  dispose: () => void;
  chooseQuality: (index: number) => void;
  setPaused: (paused: boolean) => void;
}

const INITIAL_STATE: PlaybackState = {
  status: 'idle',
  error: null,
  engine: null,
  ready: false,
};

const STALL_RECOVERY_AFTER_MS = 8000;
const SILENT_STALL_AFTER_MS = 2500;
const NETWORK_IDLE_AFTER_MS = 10000;
const NATIVE_STARTUP_IDLE_AFTER_MS = 30000;
const MEDIA_STARTUP_IDLE_AFTER_MS = 30000;

function sourceHostname(url: string): string {
  try {
    return new URL(url, window.location.href).hostname;
  } catch {
    return '';
  }
}

/** Owns exactly one media pipeline; ArtPlayer owns presentation only. */
export function usePlaybackSession({ preference }: PlaybackSessionOptions) {
  const [state, setState] = useState<PlaybackState>(INITIAL_STATE);
  const [metrics, setMetrics] = useState<PlaybackMetrics>(emptyPlaybackMetrics);
  const [levels, setLevels] = useState<PlaybackLevel[]>([]);
  const [selectedQuality, setSelectedQuality] = useState(-1);
  const sessionRef = useRef<ActiveSession | null>(null);
  const generationRef = useRef(0);
  const preferenceRef = useRef(preference);
  const stateRef = useRef(state);
  const metricsRef = useRef(metrics);
  const qualityRef = useRef(-1);
  preferenceRef.current = preference;

  const attach = useCallback(
    (
      video: HTMLVideoElement,
      url: string,
      options: PlaybackAttachOptions = {}
    ): (() => void) => {
      sessionRef.current?.dispose();
      const generation = ++generationRef.current;
      const attachedAt = performance.now();
      const frameVideo = video as FrameVideo;
      const budget = new RecoveryBudget();
      const listeners: Array<[string, EventListener]> = [];
      let frameBaseline = readFrameCounters(video);
      let disposed = false;
      let terminal = false;
      let ready = false;
      let manifestParsed = false;
      let positionApplied = false;
      let seeking = false;
      let settlingSeek = false;
      let ignorePause = true;
      let playRequested = false;
      let hasTargetFrame = false;
      let frameCallbackId: number | null = null;
      let intervalId: ReturnType<typeof setInterval> | null = null;
      let lastProgressAt = attachedAt;
      let lastMediaActivityAt = attachedAt;
      let lastNetworkProgressAt = attachedAt;
      let lastRequestAt = attachedAt;
      // `ready` is the once-per-attach success contract. A new seek/recovery
      // still needs its own bounded wait for the current target's picture.
      let targetWaitStartedAt: number | null = attachedAt;
      let targetWaitReason: 'initial' | 'seek' | 'recovery' = 'initial';
      let hasLoadedMainFragment = false;
      let targetMediaStalled = false;
      let deferredFatalFailure: PlaybackFailure | null = null;
      let loadingFragment: Fragment | null = null;
      let observedFragment: Fragment | null = null;
      let observedStats: Fragment['stats'] | null = null;
      let observedBytes = 0;
      const otherTrackBytes = new WeakMap<Fragment['stats'], number>();
      let lastMediaTime = Math.max(0, options.startTime ?? 0);
      let progressBase = lastMediaTime;
      let rebufferStartedAt: number | null = null;
      let totalRebufferMs = 0;
      let currentMetrics = emptyPlaybackMetrics();
      let lastFailure: PlaybackFailure = {
        kind: 'network',
        permanent: false,
        message: '播放源长时间未能恢复，请重试或手动换源。',
      };
      const session: ActiveSession = {
        video,
        url,
        options,
        paused: options.paused ?? false,
        target: Math.max(0, options.startTime ?? 0),
        hls: null,
        dispose: () => undefined,
        chooseQuality: () => undefined,
        setPaused: () => undefined,
      };
      sessionRef.current = session;
      qualityRef.current = -1;
      setSelectedQuality(-1);
      setLevels([]);
      currentMetrics.sourceHost = sourceHostname(url);
      currentMetrics.loadStage = 'attaching';
      currentMetrics.playbackRate = options.playbackRate ?? 1;
      metricsRef.current = currentMetrics;
      setMetrics(currentMetrics);
      stateRef.current = { ...INITIAL_STATE, status: 'loading' };
      setState(stateRef.current);

      const isCurrent = () =>
        !disposed &&
        generationRef.current === generation &&
        sessionRef.current === session;

      const updateState = (patch: Partial<PlaybackState>) => {
        if (!isCurrent()) return;
        const next = { ...stateRef.current, ...patch };
        if (
          next.status !== stateRef.current.status ||
          next.error !== stateRef.current.error ||
          next.ready !== stateRef.current.ready ||
          next.engine !== stateRef.current.engine
        ) {
          stateRef.current = next;
          setState(next);
        }
      };

      const closeRebuffer = (now: number) => {
        if (rebufferStartedAt !== null) {
          totalRebufferMs += Math.max(0, now - rebufferStartedAt);
          rebufferStartedAt = null;
        }
      };

      const snapshotMetrics = () => {
        if (!isCurrent()) return;
        const now = performance.now();
        const counters = readFrameCounters(video);
        // Browser counters may reset asynchronously when the same element is
        // attached to a different MediaSource or reloaded after a media error.
        if (
          counters &&
          frameBaseline &&
          counters.totalFrames < frameBaseline.totalFrames
        ) {
          frameBaseline = { totalFrames: 0, droppedFrames: 0 };
        }
        const totalFrames = counters
          ? Math.max(
              0,
              counters.totalFrames - (frameBaseline?.totalFrames ?? 0)
            )
          : null;
        const droppedFrames = counters
          ? Math.max(
              0,
              counters.droppedFrames - (frameBaseline?.droppedFrames ?? 0)
            )
          : null;
        currentMetrics = {
          ...currentMetrics,
          bufferSeconds: getContinuousBufferSeconds(
            video.buffered,
            video.currentTime
          ),
          currentTime: video.currentTime,
          playbackRate: video.playbackRate,
          currentLevel: session.hls?.currentLevel ?? -1,
          totalFrames,
          droppedFrames,
          dropRatio:
            totalFrames !== null && totalFrames > 0 && droppedFrames !== null
              ? droppedFrames / totalFrames
              : null,
          rebufferMs:
            totalRebufferMs +
            (rebufferStartedAt === null ? 0 : now - rebufferStartedAt),
          faultElapsedMs: budget.elapsed(now),
          recoveryAttempts: budget.attempts,
          networkIdleMs: Math.max(0, now - lastNetworkProgressAt),
        };
        metricsRef.current = currentMetrics;
        setMetrics(currentMetrics);
      };

      const networkProgress = () => {
        const now = performance.now();
        lastNetworkProgressAt = now;
        // Bytes/complete responses demonstrate that the network is advancing.
        // This does not re-arm recovery: only healthy media playback does that.
        if (
          budget.active &&
          (lastFailure.kind === 'network' ||
            (targetWaitStartedAt !== null && targetMediaStalled))
        )
          budget.pause(now);
      };

      const mediaProgress = () => {
        const now = performance.now();
        lastMediaActivityAt = now;
        if (targetWaitStartedAt !== null && targetMediaStalled)
          budget.pause(now);
      };

      const requestStage = (stage: PlaybackMetrics['loadStage']) => {
        if (!isCurrent() || terminal) return;
        currentMetrics.loadStage = stage;
        lastRequestAt = performance.now();
      };

      const observeNetwork = () => {
        const inFlight = session.hls?.inFlightFragments;
        let activeRequest = false;
        // An alternate audio/subtitle request may still be making startup
        // progress after the main fragment has finished downloading.
        Object.values(inFlight ?? {}).forEach((flight) => {
          const fragment = flight?.frag;
          if (!fragment) return;
          const { stats } = fragment;
          if (!stats.loading.end && !stats.aborted) activeRequest = true;
          if (fragment.type === 'main') return;
          const previous = otherTrackBytes.get(stats) ?? 0;
          if (stats.loaded > previous) networkProgress();
          otherTrackBytes.set(stats, stats.loaded);
        });
        const fragment = inFlight?.main?.frag ?? loadingFragment;
        if (!fragment) return activeRequest;
        if (!fragment.stats.loading.end && !fragment.stats.aborted)
          activeRequest = true;
        if (
          fragment !== observedFragment ||
          fragment.stats !== observedStats ||
          fragment.stats.loaded < observedBytes
        ) {
          observedFragment = fragment;
          observedStats = fragment.stats;
          observedBytes = 0;
        }
        const bytes = fragment.stats.loaded;
        currentMetrics.requestBytes = bytes;
        if (bytes > observedBytes) {
          observedBytes = bytes;
          networkProgress();
        }
        if (
          !session.paused &&
          !video.ended &&
          bytes > 0 &&
          !fragment.stats.loading.end &&
          !fragment.stats.aborted &&
          performance.now() - lastNetworkProgressAt >= NETWORK_IDLE_AFTER_MS
        ) {
          lastFailure = {
            kind: 'network',
            permanent: false,
            message: '视频分片传输长时间没有进展，请重试或手动换源。',
          };
          // Confirmed inactivity starts the fault clock. Time spent receiving
          // a slow but healthy first fragment is never charged to this budget.
          budget.begin(performance.now());
        }
        return activeRequest;
      };

      const fail = (message: string) => {
        if (!isCurrent() || terminal) return;
        terminal = true;
        closeRebuffer(performance.now());
        session.hls?.stopLoad();
        ignorePause = true;
        video.pause();
        if (intervalId !== null) clearInterval(intervalId);
        intervalId = null;
        if (frameCallbackId !== null) {
          frameVideo.cancelVideoFrameCallback?.(frameCallbackId);
          frameCallbackId = null;
        }
        updateState({ status: 'failed', error: message });
        snapshotMetrics();
        if (isCurrent()) options.onFailure?.(message);
      };

      const applyPosition = () => {
        if (!isCurrent() || terminal || positionApplied || video.readyState < 1)
          return;
        const duration = video.duration;
        if (Number.isFinite(duration) && duration > 0) {
          session.target = Math.min(
            session.target,
            Math.max(0, duration - 0.1)
          );
        }
        try {
          if (Math.abs(video.currentTime - session.target) > 0.15) {
            video.currentTime = session.target;
          }
          positionApplied = true;
          progressBase = video.currentTime;
          lastMediaTime = video.currentTime;
        } catch {
          // Some native engines expose metadata before the range is seekable.
          // A later loadeddata/canplay/progress event will retry this assignment.
        }
      };

      const requestPlay = () => {
        if (
          !isCurrent() ||
          terminal ||
          session.paused ||
          playRequested ||
          video.readyState < 2
        )
          return;
        playRequested = true;
        let result: Promise<void> | undefined;
        try {
          result = video.play();
        } catch {
          playRequested = false;
          fail('视频无法开始播放，请重试或手动换源。');
          return;
        }
        result?.catch((error: unknown) => {
          if (!isCurrent() || terminal) return;
          if (error instanceof Error && error.name === 'AbortError') {
            playRequested = false;
            return;
          }
          if (error instanceof Error && error.name === 'NotSupportedError') {
            fail('当前设备不支持此播放源的格式，请手动换源。');
            return;
          }
          // Autoplay policy is not a broken source. Keep the decoded frame and
          // let a subsequent user play gesture resume the same pipeline.
          session.paused = true;
          ignorePause = false;
          budget.pause(performance.now());
          updateState({ status: 'paused' });
        });
      };

      const atTarget = () =>
        positionApplied &&
        !video.seeking &&
        video.currentTime >= session.target - 0.35;

      const confirmTarget = () => {
        targetWaitStartedAt = null;
        targetMediaStalled = false;
        settlingSeek = false;
      };

      const markReady = () => {
        if (!isCurrent() || terminal || ready) return;
        ready = true;
        ignorePause = false;
        currentMetrics.startupMs = performance.now() - attachedAt;
        // A successful first load without recovery must not consume a later
        // network-failure budget merely because initial buffering took time.
        if (budget.attempts === 0) budget.reset();
        updateState({
          ready: true,
          status: session.paused ? 'paused' : 'playing',
          error: null,
        });
        snapshotMetrics();
        if (isCurrent()) options.onReady?.();
      };

      const observeProgress = (framePresented = false, mediaTime?: number) => {
        if (!isCurrent() || terminal) return;
        const now = performance.now();
        if (session.paused) budget.pause(now);
        if (budget.active && budget.remaining(now) <= 0) {
          fail(lastFailure.message);
          return;
        }
        applyPosition();
        const time = mediaTime ?? video.currentTime;
        // A presentation callback queued before a backwards seek can arrive
        // after currentTime has moved. It must neither confirm the new target
        // nor move lastMediaTime back to the old position. Allow normal frame /
        // media clock skew, including 150ms of wall time at the selected rate.
        const frameTolerance = Math.max(0.35, video.playbackRate * 0.15);
        if (
          framePresented &&
          (!Number.isFinite(time) ||
            Math.abs(time - video.currentTime) > frameTolerance)
        )
          return;
        const targetReached = atTarget();
        if (framePresented && targetReached && time >= session.target - 0.35) {
          if (!hasTargetFrame) mediaProgress();
          hasTargetFrame = true;
        }
        if (
          !frameVideo.requestVideoFrameCallback &&
          targetReached &&
          video.readyState >= 2
        ) {
          // Older engines do not expose presentation callbacks. HAVE_CURRENT_DATA
          // confirms a decoded frame; advancing media time confirms playback.
          hasTargetFrame = true;
        }
        if (session.paused) {
          if (hasTargetFrame && targetReached && !seeking) {
            confirmTarget();
            budget.pause(now);
            video.pause();
            updateState({ status: 'paused' });
            markReady();
          }
          return;
        }
        const advanced = time > lastMediaTime + 0.02;
        if (advanced && targetReached && !seeking && video.readyState >= 2) {
          mediaProgress();
          lastProgressAt = now;
          lastMediaTime = time;
          if (hasTargetFrame) {
            ignorePause = false;
            closeRebuffer(now);
            budget.progress(now);
            if (time > progressBase + 0.04) {
              confirmTarget();
              markReady();
            }
            if (ready && targetWaitStartedAt === null)
              updateState({ status: 'playing', error: null });
          }
        }
      };

      const beginStall = () => {
        if (
          !isCurrent() ||
          terminal ||
          session.paused ||
          video.ended ||
          seeking ||
          settlingSeek ||
          (ready && targetWaitStartedAt !== null)
        )
          return;
        const now = performance.now();
        if (!ready) {
          updateState({ status: 'loading' });
          return;
        }
        // A real wait is not healthy playback, even while requests keep moving
        // and there is no reason to charge the failure budget yet.
        budget.interruptHealthyWindow();
        if (getContinuousBufferSeconds(video.buffered, video.currentTime) > 2) {
          lastFailure = {
            kind: 'media',
            permanent: false,
            message: '媒体解码长时间没有进展，请重试或手动换源。',
          };
          budget.begin(now);
        } else if (
          now - Math.max(lastNetworkProgressAt, lastRequestAt) >=
          NETWORK_IDLE_AFTER_MS
        ) {
          lastFailure = {
            kind: 'network',
            permanent: false,
            message: '播放源长时间未能恢复，请重试或手动换源。',
          };
          budget.begin(now);
        }
        if (ready && rebufferStartedAt === null) {
          rebufferStartedAt = now;
          currentMetrics.rebufferCount += 1;
        }
        updateState({ status: ready ? 'buffering' : 'loading' });
      };

      const recover = (kind: PlaybackFailure['kind']) => {
        if (!isCurrent() || terminal) return;
        const now = performance.now();
        if (session.paused) {
          deferredFatalFailure = lastFailure;
          budget.pause(now);
          updateState({ status: 'paused' });
          return;
        }
        budget.begin(now);
        if (!budget.recover(now)) {
          if (budget.remaining(now) <= 0) fail(lastFailure.message);
          return;
        }
        session.target = Math.max(session.target, video.currentTime || 0);
        positionApplied = false;
        hasTargetFrame = false;
        progressBase = session.target;
        lastMediaTime = session.target;
        ignorePause = !session.hls || kind === 'media';
        playRequested = false;
        targetWaitStartedAt = now;
        targetWaitReason = 'recovery';
        targetMediaStalled = kind === 'media';
        seeking = false;
        settlingSeek = true;
        // A previously completed fragment does not prove that the reattached
        // pipeline has received media. Its fault budget remains cumulative.
        hasLoadedMainFragment = false;
        loadingFragment = null;
        lastMediaActivityAt = now;
        updateState({ status: 'recovering' });
        try {
          if (session.hls) {
            if (kind === 'media') session.hls.recoverMediaError();
            else {
              const lastError = currentMetrics.lastError?.details;
              restartHlsNetwork(
                session.hls,
                url,
                session.target,
                !manifestParsed &&
                  (lastError === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
                    lastError === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT)
              );
              applyPosition();
              requestPlay();
            }
          } else {
            video.load();
          }
        } catch {
          fail(lastFailure.message);
        }
      };

      session.setPaused = (paused: boolean) => {
        if (!isCurrent() || terminal) return;
        const now = performance.now();
        session.paused = paused;
        ignorePause = false;
        playRequested = false;
        if (paused) {
          closeRebuffer(now);
          budget.pause(now);
          video.pause();
          updateState({ status: 'paused' });
          return;
        }
        lastProgressAt = now;
        if (targetWaitStartedAt !== null) targetWaitStartedAt = now;
        if (deferredFatalFailure) {
          lastFailure = deferredFatalFailure;
          deferredFatalFailure = null;
          if (lastFailure.permanent) fail(lastFailure.message);
          else recover(lastFailure.kind);
          return;
        }
        updateState({ status: 'loading' });
        requestPlay();
      };

      const listen = (name: string, callback: () => void) => {
        const guarded = () => {
          if (isCurrent() && !terminal) callback();
        };
        video.addEventListener(name, guarded);
        listeners.push([name, guarded]);
      };

      listen('loadedmetadata', () => {
        // A media reset can emit pause. Once the new metadata has arrived,
        // subsequent pauses represent an actionable user/player request.
        ignorePause = false;
        mediaProgress();
        if (!session.hls) networkProgress();
        applyPosition();
        requestPlay();
      });
      listen('loadeddata', () => {
        mediaProgress();
        if (!session.hls) networkProgress();
        applyPosition();
        observeProgress();
        requestPlay();
      });
      listen('canplay', () => {
        mediaProgress();
        if (!session.hls) networkProgress();
        applyPosition();
        observeProgress();
        requestPlay();
      });
      listen('progress', () => {
        if (!session.hls) networkProgress();
        applyPosition();
      });
      listen('timeupdate', () => observeProgress());
      listen('playing', () => {
        ignorePause = false;
        lastProgressAt = performance.now();
        // The playing event alone does not prove the target frame was shown.
        observeProgress();
      });
      listen('play', () => {
        const wasPaused = session.paused;
        session.paused = false;
        ignorePause = false;
        playRequested = true;
        lastProgressAt = performance.now();
        if (wasPaused && targetWaitStartedAt !== null)
          targetWaitStartedAt = lastProgressAt;
        if (deferredFatalFailure) {
          lastFailure = deferredFatalFailure;
          deferredFatalFailure = null;
          if (lastFailure.permanent) fail(lastFailure.message);
          else recover(lastFailure.kind);
          return;
        }
        if (ready) updateState({ status: 'loading' });
      });
      listen('pause', () => {
        if (ignorePause || video.ended) return;
        session.paused = true;
        playRequested = false;
        closeRebuffer(performance.now());
        budget.pause(performance.now());
        updateState({ status: 'paused' });
      });
      listen('waiting', beginStall);
      listen('stalled', () => {
        // A stalled network request with ample playable buffer is not rebuffering.
        if (getContinuousBufferSeconds(video.buffered, video.currentTime) < 0.5)
          beginStall();
      });
      listen('seeking', () => {
        const now = performance.now();
        const changedTarget =
          targetWaitStartedAt === null ||
          Math.abs(video.currentTime - session.target) > 0.35;
        if (changedTarget) {
          // User navigation pauses the current fault and breaks the healthy
          // window. The seek generated by restoring this same target must not
          // repeatedly suspend an automatic recovery's active budget.
          budget.pause(now);
          targetWaitStartedAt = now;
          targetWaitReason = 'seek';
          hasLoadedMainFragment = false;
          targetMediaStalled = false;
          lastMediaActivityAt = now;
        }
        seeking = true;
        settlingSeek = true;
        closeRebuffer(now);
        session.target = video.currentTime;
        progressBase = video.currentTime;
        lastMediaTime = video.currentTime;
        hasTargetFrame = false;
        updateState({ status: 'seeking' });
      });
      listen('seeked', () => {
        seeking = false;
        lastProgressAt = performance.now();
        observeProgress();
        requestPlay();
      });
      listen('ended', () => {
        closeRebuffer(performance.now());
        budget.pause(performance.now());
        updateState({ status: 'ended' });
      });
      listen('error', () => {
        if (session.hls) return; // hls.js classifies and handles MSE errors.
        const code = video.error?.code;
        lastFailure = {
          kind: code === 4 ? 'unsupported' : code === 3 ? 'media' : 'network',
          permanent: code === 4,
          message:
            code === 4
              ? '当前设备不支持此播放源的格式，请手动换源。'
              : '原生播放器加载失败，请重试或手动换源。',
        };
        if (session.paused) {
          budget.pause(performance.now());
          // play() can reject without a play event once the element has a
          // MediaError. Expose retry now instead of waiting on that missing event.
          if (video.error) fail(lastFailure.message);
          else deferredFatalFailure = lastFailure;
          return;
        }
        if (lastFailure.permanent) {
          fail(lastFailure.message);
          return;
        }
        recover(lastFailure.kind);
      });

      const scheduleFrame = () => {
        if (!isCurrent() || terminal || !frameVideo.requestVideoFrameCallback)
          return;
        frameCallbackId = frameVideo.requestVideoFrameCallback(
          (_, metadata) => {
            if (!isCurrent() || terminal) return;
            observeProgress(true, metadata.mediaTime);
            scheduleFrame();
          }
        );
      };

      session.dispose = () => {
        if (disposed) return;
        disposed = true;
        listeners.forEach(([name, callback]) =>
          video.removeEventListener(name, callback)
        );
        if (intervalId !== null) clearInterval(intervalId);
        if (frameCallbackId !== null)
          frameVideo.cancelVideoFrameCallback?.(frameCallbackId);
        const ownedHls = session.hls;
        session.hls = null;
        ownedHls?.destroy();
        const compatibleVideo = video as HTMLVideoElement & { hls?: Hls };
        if (compatibleVideo.hls === ownedHls) delete compatibleVideo.hls;
        video.pause();
        video.removeAttribute('src');
        video.load();
        if (sessionRef.current === session) sessionRef.current = null;
      };

      session.chooseQuality = (index: number) => {
        if (!isCurrent() || terminal || !session.hls) return;
        if (
          !Number.isInteger(index) ||
          index < -1 ||
          index >= session.hls.levels.length
        )
          return;
        session.hls.capLevelToPlayerSize =
          index === -1 && preferenceRef.current === 'smooth';
        // nextLevel preserves the currently playing fragment, unlike currentLevel.
        session.hls.nextLevel = index;
        qualityRef.current = index;
        setSelectedQuality(index);
      };

      video.preload = 'auto';
      video.playsInline = true;
      video.playbackRate = options.playbackRate ?? 1;
      const nativeFile = /\.(mp4|webm|og[gv]|mov)(?:$|[?#])/i.test(url);

      try {
        if (!nativeFile && Hls.isSupported()) {
          const hls = new Hls(
            createHlsConfig(preferenceRef.current, session.target || -1)
          );
          session.hls = hls;
          (video as HTMLVideoElement & { hls?: Hls }).hls = hls;
          currentMetrics.workerStatus = 'requested';
          updateState({ engine: 'hls.js' });
          hls.once(Hls.Events.MEDIA_ATTACHED, () => {
            if (isCurrent() && !terminal) hls.loadSource(url);
          });
          hls.on(Hls.Events.MANIFEST_LOADING, () => requestStage('manifest'));
          hls.on(Hls.Events.LEVEL_LOADING, () => requestStage('playlist'));
          hls.on(Hls.Events.AUDIO_TRACK_LOADING, () =>
            requestStage('playlist')
          );
          hls.on(Hls.Events.SUBTITLE_TRACK_LOADING, () =>
            requestStage('playlist')
          );
          hls.on(Hls.Events.KEY_LOADING, () => requestStage('key'));
          hls.on(Hls.Events.MANIFEST_LOADED, () => {
            if (isCurrent() && !terminal) networkProgress();
          });
          hls.on(Hls.Events.LEVEL_LOADED, () => {
            if (isCurrent() && !terminal) networkProgress();
          });
          hls.on(Hls.Events.AUDIO_TRACK_LOADED, () => {
            if (isCurrent() && !terminal) networkProgress();
          });
          hls.on(Hls.Events.SUBTITLE_TRACK_LOADED, () => {
            if (isCurrent() && !terminal) networkProgress();
          });
          hls.on(Hls.Events.KEY_LOADED, () => {
            if (isCurrent() && !terminal) networkProgress();
          });
          hls.on(Hls.Events.FRAG_LOADING, (_, data) => {
            if (!isCurrent() || terminal) return;
            if (data.frag.type === 'main') loadingFragment = data.frag;
            requestStage('fragment');
          });
          hls.on(Hls.Events.FRAG_PARSED, () => {
            if (isCurrent() && !terminal) mediaProgress();
          });
          hls.on(Hls.Events.BUFFER_APPENDED, () => {
            if (isCurrent() && !terminal) mediaProgress();
          });
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!isCurrent() || terminal) return;
            manifestParsed = true;
            setLevels(
              hls.levels.map((level, index) => ({
                index,
                width: level.width || 0,
                height: level.height || 0,
                bitrate: level.bitrate || 0,
                label: `${
                  level.height ? `${level.height}p` : `线路 ${index + 1}`
                }${
                  level.bitrate
                    ? ` · ${(level.bitrate / 1_000_000).toFixed(1)} Mbps`
                    : ''
                }`,
              }))
            );
            applyPosition();
            requestPlay();
          });
          hls.on(Hls.Events.FRAG_LOADED, (_, data) => {
            if (!isCurrent() || terminal) return;
            networkProgress();
            if (data.frag.type !== 'main' || data.frag.sn === 'initSegment')
              return;
            hasLoadedMainFragment = true;
            currentMetrics.loadStage = 'media';
            currentMetrics.requestBytes = data.frag.stats.loaded;
            const sample = measureFragment(data.frag.stats);
            if (!sample) return;
            currentMetrics = {
              ...currentMetrics,
              ...sample,
              throughputMbps:
                sample.throughputMbps === null
                  ? currentMetrics.throughputMbps
                  : currentMetrics.throughputMbps === null
                  ? sample.throughputMbps
                  : currentMetrics.throughputMbps * 0.65 +
                    sample.throughputMbps * 0.35,
              fragmentDurationSeconds: data.frag.duration,
            };
          });
          hls.on(Hls.Events.ERROR, (_, data: ErrorData) => {
            if (!isCurrent() || terminal) return;
            currentMetrics.lastError = {
              type: data.type,
              details: data.details,
              fatal: data.fatal,
              httpStatus: data.response?.code ?? null,
              atMs: performance.now() - attachedAt,
            };
            if (data.event === 'demuxerWorker') {
              currentMetrics.workerStatus = 'fallback';
              // hls.js performs its own worker-to-main-thread fallback.
              if (!data.fatal) return;
            }
            if (data.details === Hls.ErrorDetails.INTERNAL_ABORTED) return;
            lastFailure = classifyHlsError(data);
            if (session.paused) {
              budget.pause(performance.now());
              if (data.fatal && video.error) fail(lastFailure.message);
              else if (data.fatal) deferredFatalFailure = lastFailure;
              return;
            }
            if (lastFailure.permanent && data.fatal) {
              fail(lastFailure.message);
              return;
            }
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !data.fatal) {
              // HLS.js may recover a bad variant/segment internally. Do not
              // promote a non-fatal HTTP response into a terminal source error.
              lastFailure = {
                ...lastFailure,
                kind: 'network',
                permanent: false,
              };
            }
            // The first confirmed error starts the shared retry budget; normal
            // TTFB, playlist/key setup and byte transfer are not failure time.
            budget.begin(performance.now());
            if (data.fatal) recover(lastFailure.kind);
          });
          hls.attachMedia(video);
        } else if (
          nativeFile ||
          video.canPlayType('application/vnd.apple.mpegurl') ||
          video.canPlayType('application/x-mpegURL')
        ) {
          currentMetrics.workerStatus = 'native';
          currentMetrics.loadStage = 'native';
          updateState({ engine: 'native' });
          video.src = url;
          video.load();
        } else {
          fail('当前浏览器不支持此视频格式，请使用支持 HLS 的浏览器。');
        }
      } catch {
        fail('播放器初始化失败，请重试或手动换源。');
      }

      scheduleFrame();
      if (!terminal) {
        intervalId = setInterval(() => {
          if (!isCurrent() || terminal) return;
          const now = performance.now();
          const activeFragmentRequest = observeNetwork();
          observeProgress();
          if (terminal) return;
          if (session.paused || video.ended) {
            budget.pause(now);
            snapshotMetrics();
            return;
          }
          if (
            session.hls &&
            targetWaitStartedAt !== null &&
            (hasLoadedMainFragment || targetWaitReason !== 'initial') &&
            !activeFragmentRequest &&
            now -
              Math.max(
                lastMediaActivityAt,
                lastProgressAt,
                lastNetworkProgressAt,
                lastRequestAt,
                targetWaitStartedAt
              ) >=
              MEDIA_STARTUP_IDLE_AFTER_MS
          ) {
            // Every new target needs a picture, including seeks after an earlier
            // success. Still never interrupt an actively progressing download.
            targetMediaStalled =
              hasLoadedMainFragment ||
              getContinuousBufferSeconds(video.buffered, video.currentTime) > 0;
            lastFailure = {
              kind: targetMediaStalled ? 'media' : 'network',
              permanent: false,
              message: targetMediaStalled
                ? '视频已下载但目标画面长时间未能解码，请重试或手动换源。'
                : '所选位置长时间没有加载进展，请重试或手动换源。',
            };
            budget.begin(now);
          }
          if (
            !session.hls &&
            stateRef.current.engine === 'native' &&
            targetWaitStartedAt !== null &&
            now -
              Math.max(
                targetWaitStartedAt,
                lastNetworkProgressAt,
                lastMediaActivityAt
              ) >=
              NATIVE_STARTUP_IDLE_AFTER_MS
          ) {
            lastFailure = {
              kind: 'network',
              permanent: false,
              message: '原生播放器长时间没有加载进展，请重试或手动换源。',
            };
            budget.begin(now);
          }
          if (
            ready &&
            !session.paused &&
            !seeking &&
            !settlingSeek &&
            targetWaitStartedAt === null &&
            !video.ended &&
            now - lastProgressAt >= SILENT_STALL_AFTER_MS
          ) {
            beginStall();
          }
          if (budget.active) {
            if (budget.remaining(now) <= 0) {
              fail(lastFailure.message);
              return;
            }
            if (
              !session.paused &&
              now - lastProgressAt >= STALL_RECOVERY_AFTER_MS &&
              (lastFailure.kind !== 'network' ||
                now - Math.max(lastNetworkProgressAt, lastRequestAt) >=
                  NETWORK_IDLE_AFTER_MS) &&
              budget.attempts === 0
            ) {
              const buffered = getContinuousBufferSeconds(
                video.buffered,
                video.currentTime
              );
              recover(
                lastFailure.kind === 'media' || buffered > 2
                  ? 'media'
                  : 'network'
              );
            }
          }
          snapshotMetrics();
        }, 500);
      }
      snapshotMetrics();
      return session.dispose;
    },
    []
  );

  const destroy = useCallback(() => {
    ++generationRef.current;
    sessionRef.current?.dispose();
    sessionRef.current = null;
    stateRef.current = INITIAL_STATE;
    metricsRef.current = emptyPlaybackMetrics();
    qualityRef.current = -1;
    setState(INITIAL_STATE);
    setMetrics(metricsRef.current);
    setLevels([]);
    setSelectedQuality(-1);
  }, []);

  const retry = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    const previousQuality = qualityRef.current;
    const cleanup = attach(current.video, current.url, {
      ...current.options,
      startTime: current.video.currentTime || current.target,
      paused: current.paused,
      playbackRate: current.video.playbackRate,
    });
    // Quality is restored after the manifest provides the new real level list.
    const next = sessionRef.current;
    if (next?.hls && previousQuality >= 0) {
      next.hls.once(Hls.Events.MANIFEST_PARSED, () => {
        if (sessionRef.current === next) next.chooseQuality(previousQuality);
      });
    }
    return cleanup;
  }, [attach]);

  const setQuality = useCallback((index: number) => {
    sessionRef.current?.chooseQuality(index);
  }, []);

  const setPaused = useCallback((paused: boolean) => {
    sessionRef.current?.setPaused(paused);
  }, []);

  const getPlaybackIntent = useCallback((): PlaybackIntent | null => {
    const current = sessionRef.current;
    if (!current) return null;
    return {
      paused: current.paused,
      playbackRate: current.video.playbackRate,
    };
  }, []);

  const exportDiagnostics = useCallback(
    () =>
      JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          hlsVersion: Hls.version,
          preference: preferenceRef.current,
          selectedQuality: qualityRef.current,
          state: stateRef.current,
          metrics: metricsRef.current,
        },
        null,
        2
      ),
    []
  );

  const copyDiagnostics = useCallback(async () => {
    try {
      if (!navigator.clipboard?.writeText) return false;
      await navigator.clipboard.writeText(exportDiagnostics());
      return true;
    } catch {
      return false;
    }
  }, [exportDiagnostics]);

  useEffect(() => {
    const hls = sessionRef.current?.hls;
    if (hls && qualityRef.current === -1)
      hls.capLevelToPlayerSize = preference === 'smooth';
  }, [preference]);

  useEffect(
    () => () => {
      ++generationRef.current;
      sessionRef.current?.dispose();
      sessionRef.current = null;
    },
    []
  );

  return {
    attach,
    destroy,
    retry,
    setQuality,
    setPaused,
    getPlaybackIntent,
    status: state.status,
    state,
    metrics,
    levels,
    selectedQuality,
    copyDiagnostics,
    exportDiagnostics,
  };
}
