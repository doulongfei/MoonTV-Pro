import Hls, { ErrorData, HlsConfig } from 'hls.js';

import { PlaybackFailure, PlaybackPreference } from '@/lib/player/types';

/** This is copied from the installed hls.js package before every build. */
export function getHlsWorkerPath(): string {
  return `/player/hls-${Hls.version}.worker.js`;
}

/** Standard loaders preserve discontinuities, keys, byte ranges and timestamps. */
export function createHlsConfig(
  preference: PlaybackPreference,
  startPosition = -1
): Partial<HlsConfig> {
  const retry = {
    maxNumRetry: 1,
    retryDelayMs: 300,
    maxRetryDelayMs: 1000,
  };
  return {
    enableWorker: true,
    workerPath: getHlsWorkerPath(),
    progressive: false,
    lowLatencyMode: false,
    maxBufferLength: 60,
    maxMaxBufferLength: 120,
    backBufferLength: 30,
    maxBufferSize: 60 * 1000 * 1000,
    startPosition,
    startLevel: -1,
    capLevelToPlayerSize: preference === 'smooth',
    preserveManualLevelOnError: true,
    manifestLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 10000,
        maxLoadTimeMs: 20000,
        timeoutRetry: { ...retry },
        errorRetry: { ...retry },
      },
    },
    playlistLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 10000,
        maxLoadTimeMs: 20000,
        timeoutRetry: { ...retry },
        errorRetry: { ...retry },
      },
    },
    fragLoadPolicy: {
      default: {
        // A VOD fragment may contain many seconds of media. Retain HLS.js's
        // normal transfer allowance; the session detects actual byte inactivity.
        maxTimeToFirstByteMs: 10000,
        maxLoadTimeMs: 120000,
        timeoutRetry: { ...retry },
        errorRetry: { ...retry },
      },
    },
    keyLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 10000,
        maxLoadTimeMs: 20000,
        timeoutRetry: { ...retry },
        errorRetry: { ...retry },
      },
    },
  };
}

/** startLoad resumes known levels; only loadSource can retry an absent manifest. */
export function restartHlsNetwork(
  hls: Pick<Hls, 'loadSource' | 'stopLoad' | 'startLoad'>,
  url: string,
  startPosition: number,
  reloadManifest: boolean
) {
  if (reloadManifest) {
    hls.loadSource(url);
    return;
  }
  hls.stopLoad();
  hls.startLoad(startPosition);
}

export function classifyHlsError(data: ErrorData): PlaybackFailure {
  const code = data.response?.code;
  if (code === 401 || code === 403) {
    return {
      kind: 'authorization',
      permanent: true,
      message: '播放源拒绝访问或地址已过期，请重试获取地址或手动换源。',
    };
  }
  if (code === 404 || code === 410) {
    return {
      kind: 'unavailable',
      permanent: true,
      message: '播放资源已失效，请手动换源。',
    };
  }
  if (
    /incompatiblecodecs|addcodec|manifestparsing|levelparsing|fragdecrypt/i.test(
      data.details
    ) ||
    data.type === Hls.ErrorTypes.KEY_SYSTEM_ERROR
  ) {
    return {
      kind: 'unsupported',
      permanent: true,
      message: '当前设备不支持此播放源的格式，或播放清单无法解析，请手动换源。',
    };
  }
  if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
    return {
      kind: 'network',
      permanent: false,
      message: '播放源连接超时或下载中断，请重试或手动换源。',
    };
  }
  if (
    data.type === Hls.ErrorTypes.MEDIA_ERROR ||
    data.type === Hls.ErrorTypes.MUX_ERROR
  ) {
    return {
      kind: 'media',
      permanent: false,
      message: '视频解码或媒体缓冲异常，请重试或手动换源。',
    };
  }
  return {
    kind: 'unknown',
    permanent: false,
    message: '播放异常，请重试或手动换源。',
  };
}
