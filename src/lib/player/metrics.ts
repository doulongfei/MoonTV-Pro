import { PlaybackMetrics } from '@/lib/player/types';

export const FAILURE_BUDGET_MS = 20_000;
export const RECOVERY_RESET_MS = 30_000;

/** Never count a later buffered range across a gap as playable buffer. */
export function getContinuousBufferSeconds(
  ranges: TimeRanges,
  currentTime: number
): number {
  for (let index = 0; index < ranges.length; index += 1) {
    const start = ranges.start(index);
    const end = ranges.end(index);
    if (start <= currentTime + 0.05 && end >= currentTime) {
      return Math.max(0, end - currentTime);
    }
  }
  return 0;
}

interface FragmentTiming {
  loaded: number;
  loading: { start: number; first: number; end: number };
}

export function measureFragment(stats: FragmentTiming) {
  const { start, first, end } = stats.loading;
  const transferMs = end - first;
  if (
    stats.loaded <= 0 ||
    ![start, first, end].every(Number.isFinite) ||
    first < start ||
    end < first ||
    end <= start
  ) {
    return null;
  }
  return {
    fragmentLoadMs: end - start,
    fragmentTtfbMs: first - start,
    throughputMbps:
      transferMs > 0 ? (stats.loaded * 8) / transferMs / 1000 : null,
  };
}

export function emptyPlaybackMetrics(): PlaybackMetrics {
  return {
    loadStage: 'idle',
    requestBytes: 0,
    networkIdleMs: null,
    lastError: null,
    bufferSeconds: 0,
    throughputMbps: null,
    fragmentLoadMs: null,
    fragmentTtfbMs: null,
    fragmentDurationSeconds: null,
    rebufferCount: 0,
    rebufferMs: 0,
    droppedFrames: null,
    totalFrames: null,
    dropRatio: null,
    currentLevel: -1,
    workerStatus: 'unavailable',
    startupMs: null,
    faultElapsedMs: 0,
    recoveryAttempts: 0,
    currentTime: 0,
    playbackRate: 1,
    sourceHost: '',
  };
}

/**
 * One application recovery per unstable episode. Successful playback stops the
 * failure clock, but only 30 continuous healthy seconds re-arm recovery. This
 * prevents brief recoveries from producing unbounded retry loops.
 */
export class RecoveryBudget {
  private startedAt: number | null = null;
  private spentMs = 0;
  private stableSince: number | null = null;
  attempts = 0;

  begin(now: number, requestStartedAt = now) {
    if (this.startedAt === null) {
      this.startedAt = Math.min(now, Math.max(0, requestStartedAt));
    }
    this.stableSince = null;
  }

  get active() {
    return this.startedAt !== null;
  }

  elapsed(now: number) {
    return (
      this.spentMs +
      (this.startedAt === null ? 0 : Math.max(0, now - this.startedAt))
    );
  }

  remaining(now: number) {
    return Math.max(0, FAILURE_BUDGET_MS - this.elapsed(now));
  }

  recover(now: number) {
    if (this.attempts >= 1 || this.remaining(now) <= 0) return false;
    this.attempts += 1;
    return true;
  }

  progress(now: number) {
    if (this.startedAt !== null) {
      this.spentMs += Math.max(0, now - this.startedAt);
      this.startedAt = null;
    }
    if (this.stableSince === null) this.stableSince = now;
    if (now - this.stableSince >= RECOVERY_RESET_MS) this.reset();
  }

  /** A wait breaks healthy playback without stopping an already active fault. */
  interruptHealthyWindow() {
    this.stableSince = null;
  }

  pause(now: number) {
    if (this.startedAt !== null) {
      this.spentMs += Math.max(0, now - this.startedAt);
      this.startedAt = null;
    }
    // Pausing is not evidence of 30 seconds of healthy playback.
    this.interruptHealthyWindow();
  }

  reset() {
    this.startedAt = null;
    this.spentMs = 0;
    this.stableSince = null;
    this.attempts = 0;
  }
}

export function readFrameCounters(video: HTMLVideoElement) {
  if (typeof video.getVideoPlaybackQuality === 'function') {
    const quality = video.getVideoPlaybackQuality();
    return {
      droppedFrames: quality.droppedVideoFrames,
      totalFrames: quality.totalVideoFrames,
    };
  }
  const webkitVideo = video as HTMLVideoElement & {
    webkitDroppedFrameCount?: number;
    webkitDecodedFrameCount?: number;
  };
  if (typeof webkitVideo.webkitDecodedFrameCount === 'number') {
    return {
      droppedFrames: webkitVideo.webkitDroppedFrameCount ?? 0,
      totalFrames: webkitVideo.webkitDecodedFrameCount,
    };
  }
  return null;
}
