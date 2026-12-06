export interface SourceProbeResult {
  checkedAt: number;
  quality: string;
  /** 播放清单加载耗时，不是 ICMP ping。 */
  manifestLoadMs: number | null;
  throughputBytesPerSecond: number | null;
  segmentDownloadMs: number | null;
  segmentDurationSeconds: number | null;
}

export class SourceProbeError extends Error {
  constructor(
    public readonly code:
      | 'aborted'
      | 'timeout'
      | 'network'
      | 'media'
      | 'unsupported',
    message: string
  ) {
    super(message);
    this.name = 'SourceProbeError';
  }
}

interface ProbeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

// 侧栏与全屏弹窗可能同时挂载，整页最多允许一个候选探测占用带宽。
let cancelRunningProbe: (() => void) | null = null;

function qualityLabel(width: number, height: number) {
  if (width >= 3840 || height >= 2160) return '4K';
  if (width >= 2560 || height >= 1440) return '2K';
  if (width >= 1920 || height >= 1080) return '1080p';
  if (width >= 1280 || height >= 720) return '720p';
  if (width >= 854 || height >= 480) return '480p';
  return width > 0 || height > 0 ? 'SD' : '未知';
}

/**
 * 用户主动检测一个候选的本集视频片段。成功表示视频轨已解析并进入缓冲，
 * 不等于目标首帧已经显示，也不能证明持续流畅。
 * 不发送 HEAD，不修改清单；取消、超时、失败和成功都会销毁播放器并中止下载。
 */
export function probePlaybackUrl(
  url: string,
  { signal, timeoutMs = 8000 }: ProbeOptions = {}
): Promise<SourceProbeResult> {
  return new Promise((resolve, reject) => {
    let destroyHls: (() => void) | undefined;
    let video: HTMLVideoElement | undefined;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    let manifestLoadMs: number | null = null;

    const finish = (error?: SourceProbeError, result?: SourceProbeResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (cancelRunningProbe === handleAbort) cancelRunningProbe = null;
      signal?.removeEventListener('abort', handleAbort);
      video?.removeEventListener('error', handleMediaError);
      // destroy() 中止 HLS 清单、密钥和片段的在途请求。
      destroyHls?.();
      if (video) {
        video.removeAttribute('src');
        video.remove();
      }
      if (error) reject(error);
      else if (result) resolve(result);
    };

    const handleAbort = () =>
      finish(new SourceProbeError('aborted', '检测已取消'));
    const handleMediaError = () =>
      finish(new SourceProbeError('media', '此浏览器无法解析该线路的媒体片段'));

    if (signal?.aborted) {
      handleAbort();
      return;
    }
    if (typeof document === 'undefined') {
      finish(new SourceProbeError('unsupported', '请在浏览器中检测线路'));
      return;
    }
    if (/\.(?:mp4|m4v|webm|mov)(?:[?#]|$)/i.test(url)) {
      finish(
        new SourceProbeError(
          'unsupported',
          '该媒体格式暂不支持检测，可直接选择线路播放'
        )
      );
      return;
    }

    cancelRunningProbe?.();
    cancelRunningProbe = handleAbort;

    signal?.addEventListener('abort', handleAbort, { once: true });
    timer = setTimeout(
      () =>
        finish(
          new SourceProbeError(
            'timeout',
            '检测超时：限定时间内未确认视频片段，仍可直接尝试播放'
          )
        ),
      timeoutMs
    );

    // HLS 只在明确检测时加载，普通搜索、海报及设置不会引入播放器。
    void import('hls.js')
      .then(({ default: HlsConstructor }) => {
        if (settled) return;
        if (!HlsConstructor.isSupported()) {
          finish(
            new SourceProbeError(
              'unsupported',
              '此浏览器暂不支持线路检测，请直接选择线路播放'
            )
          );
          return;
        }

        video = document.createElement('video');
        video.muted = true;
        video.preload = 'metadata';
        video.addEventListener('error', handleMediaError);

        const hls = new HlsConstructor({
          autoStartLoad: true,
          maxBufferLength: 1,
          maxMaxBufferLength: 1,
          backBufferLength: 0,
          maxBufferSize: 4 * 1000 * 1000,
          lowLatencyMode: false,
          // 仅处理一次短片段，无额外 worker 初始化与后台预取。
          enableWorker: false,
          progressive: false,
          startFragPrefetch: false,
        });
        destroyHls = () => hls.destroy();

        hls.on(HlsConstructor.Events.MANIFEST_LOADED, (_event, data) => {
          const duration = data.stats.loading.end - data.stats.loading.start;
          manifestLoadMs =
            Number.isFinite(duration) && duration >= 0 ? duration : null;
        });

        hls.on(HlsConstructor.Events.FRAG_BUFFERED, (_event, data) => {
          if (
            settled ||
            data.frag.type !== 'main' ||
            data.frag.sn === 'initSegment'
          )
            return;
          const streams = data.frag.elementaryStreams;
          const videoStream = streams?.video || streams?.audiovideo;
          // Alternate audio (and audio-only main tracks) must not report a
          // successful video probe merely because their small fragment arrived.
          if (
            !videoStream ||
            !Number.isFinite(videoStream.startPTS) ||
            !Number.isFinite(videoStream.endPTS) ||
            videoStream.endPTS <= videoStream.startPTS
          )
            return;
          const duration =
            data.frag.stats.loading.end - data.frag.stats.loading.start;
          const bytes = data.frag.stats.loaded;
          if (
            !Number.isFinite(duration) ||
            duration <= 0 ||
            !Number.isFinite(bytes) ||
            bytes <= 0
          )
            return;
          const segmentDurationSeconds =
            Number.isFinite(data.frag.duration) && data.frag.duration > 0
              ? data.frag.duration
              : null;
          const level = hls?.levels[data.frag.level];
          finish(undefined, {
            checkedAt: Date.now(),
            quality: qualityLabel(
              video?.videoWidth || level?.width || 0,
              video?.videoHeight || level?.height || 0
            ),
            manifestLoadMs,
            throughputBytesPerSecond: (bytes * 1000) / duration,
            segmentDownloadMs: duration,
            segmentDurationSeconds,
          });
        });

        hls.on(HlsConstructor.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === HlsConstructor.ErrorTypes.NETWORK_ERROR) {
            const status = data.response?.code;
            finish(
              new SourceProbeError(
                'network',
                status && status >= 400
                  ? `线路返回 HTTP ${status}，本集暂不可访问`
                  : '本集加载失败：网络或跨域访问受限'
              )
            );
          } else {
            handleMediaError();
          }
        });

        hls.attachMedia(video);
        if (!settled) hls.loadSource(url);
      })
      .catch(() => {
        finish(
          new SourceProbeError(
            'unsupported',
            '线路检测组件加载失败，请稍后重试'
          )
        );
      });
  });
}
