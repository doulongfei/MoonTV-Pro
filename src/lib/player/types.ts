export type PlaybackPreference = 'smooth' | 'quality';

export type PlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'seeking'
  | 'recovering'
  | 'ended'
  | 'failed';

export type PlaybackEngine = 'hls.js' | 'native' | null;

export interface PlaybackLevel {
  index: number;
  width: number;
  height: number;
  bitrate: number;
  label: string;
}

export interface PlaybackMetrics {
  loadStage:
    | 'idle'
    | 'attaching'
    | 'manifest'
    | 'playlist'
    | 'key'
    | 'fragment'
    | 'media'
    | 'native';
  requestBytes: number;
  networkIdleMs: number | null;
  lastError: {
    type: string;
    details: string;
    fatal: boolean;
    httpStatus: number | null;
    atMs: number;
  } | null;
  /** Contiguous playable media seconds ahead of the current position. */
  bufferSeconds: number;
  throughputMbps: number | null;
  fragmentLoadMs: number | null;
  fragmentTtfbMs: number | null;
  fragmentDurationSeconds: number | null;
  rebufferCount: number;
  rebufferMs: number;
  droppedFrames: number | null;
  totalFrames: number | null;
  dropRatio: number | null;
  currentLevel: number;
  /** Requested does not claim that the worker has actually started. */
  workerStatus: 'requested' | 'fallback' | 'native' | 'unavailable';
  startupMs: number | null;
  faultElapsedMs: number;
  recoveryAttempts: number;
  currentTime: number;
  playbackRate: number;
  sourceHost: string;
}

export interface PlaybackState {
  status: PlaybackStatus;
  error: string | null;
  engine: PlaybackEngine;
  ready: boolean;
}

export interface PlaybackAttachOptions {
  startTime?: number;
  paused?: boolean;
  playbackRate?: number;
  onReady?: () => void;
  onFailure?: (message: string) => void;
}

export interface PlaybackSessionOptions {
  preference: PlaybackPreference;
}

export interface PlaybackIntent {
  /** User intent; a failure-induced video.pause() does not change this value. */
  paused: boolean;
  playbackRate: number;
}

export type PlaybackFailureKind =
  | 'network'
  | 'media'
  | 'unsupported'
  | 'authorization'
  | 'unavailable'
  | 'unknown';

export interface PlaybackFailure {
  kind: PlaybackFailureKind;
  permanent: boolean;
  message: string;
}
