'use client';

import { useEffect, useState } from 'react';

import type { usePlaybackSession } from '@/hooks/usePlaybackSession';

type Session = ReturnType<typeof usePlaybackSession>;
type Props = {
  playback: Session;
  resolving: boolean;
  initialError: string | null;
  retry: () => void;
  onAutoQuality: () => void;
  onCancelPreparation?: () => void;
  onSources: () => void;
  onPlay: () => void;
  onReturn?: () => void;
  diagnostics: boolean;
  playbackRate: number;
  onDiagnosticsChange: (open: boolean) => void;
  notice: string;
  onDismissNotice: () => void;
  onRestart: () => void;
};

const buttonClass =
  'rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-400';
const value = (number: number | null, suffix: string, divisor = 1) =>
  number === null ? '暂无样本' : `${(number / divisor).toFixed(1)}${suffix}`;
const loadStageLabels: Record<Session['metrics']['loadStage'], string> = {
  idle: '尚未加载',
  attaching: '连接播放器',
  manifest: '获取入口清单',
  playlist: '获取媒体清单',
  key: '获取解密密钥',
  fragment: '下载视频分片',
  media: '处理媒体数据',
  native: '浏览器原生加载',
};

export default function PlaybackStatus({
  playback,
  resolving,
  initialError,
  retry,
  onAutoQuality,
  onCancelPreparation,
  onSources,
  onPlay,
  onReturn,
  diagnostics,
  playbackRate,
  onDiagnosticsChange,
  notice,
  onDismissNotice,
  onRestart,
}: Props) {
  const { status, state, metrics } = playback;
  const [showBuffering, setShowBuffering] = useState(false);
  const [showLoadingActions, setShowLoadingActions] = useState(false);
  const [copyMessage, setCopyMessage] = useState('');
  const [diagnosticText, setDiagnosticText] = useState('');
  useEffect(() => {
    setShowBuffering(false);
    if (status !== 'buffering') return;
    const timer = setTimeout(() => setShowBuffering(true), 500);
    return () => clearTimeout(timer);
  }, [status]);
  useEffect(() => {
    setShowLoadingActions(false);
    if (resolving || status !== 'loading') return;
    // A slow, healthy first load is not a failure. Offer controls without
    // consuming the media session's recovery budget or restarting requests.
    const timer = setTimeout(() => setShowLoadingActions(true), 3000);
    return () => clearTimeout(timer);
  }, [resolving, status]);
  const failed = !resolving && (status === 'failed' || Boolean(initialError));
  const preparing = resolving || status === 'loading' || status === 'idle';
  const recovering = status === 'recovering';
  const message = failed
    ? initialError || state.error || '暂时无法继续播放，进度已保留'
    : resolving
    ? '正在获取播放地址…'
    : preparing
    ? showLoadingActions && !state.ready
      ? '正在加载视频，可继续等待或选择其他线路…'
      : '正在准备播放…'
    : recovering
    ? '当前线路暂时无法播放，正在恢复…'
    : showBuffering
    ? '正在缓冲…'
    : status === 'seeking'
    ? '正在加载所选位置…'
    : '';
  const allowActions =
    !resolving &&
    (failed ||
      recovering ||
      metrics.faultElapsedMs >= 3000 ||
      (status === 'loading' && showLoadingActions));
  const payloadRatio =
    metrics.fragmentLoadMs !== null && metrics.fragmentDurationSeconds
      ? metrics.fragmentLoadMs /
        1000 /
        (metrics.fragmentDurationSeconds / Math.max(playbackRate, 0.1))
      : null;

  return (
    <div className='pointer-events-none absolute inset-0 z-40 text-white'>
      {message && (
        <div
          className={`absolute inset-0 flex items-center justify-center px-5 pb-14 ${
            failed ? 'bg-black/75' : 'bg-black/30'
          }`}
        >
          <div className='pointer-events-auto max-w-md rounded-xl bg-black/70 p-5 text-center shadow-xl'>
            <p
              role='status'
              aria-live='polite'
              aria-atomic='true'
              className='text-base leading-relaxed'
            >
              {message}
            </p>
            {failed && (
              <p className='mt-2 text-sm text-gray-300'>
                当前影片、集数和已保存进度将保留。
              </p>
            )}
            {onCancelPreparation && (
              <button
                type='button'
                className={`${buttonClass} mt-3 bg-white/15 hover:bg-white/25`}
                onClick={onCancelPreparation}
              >
                取消切换
              </button>
            )}
            {allowActions && (
              <div className='mt-4 flex flex-wrap justify-center gap-2'>
                {playback.selectedQuality !== -1 &&
                  playback.levels.length > 1 && (
                    <button
                      type='button'
                      className={`${buttonClass} bg-white/15 hover:bg-white/25`}
                      onClick={onAutoQuality}
                    >
                      切回自动画质
                    </button>
                  )}
                <button
                  type='button'
                  className={`${buttonClass} bg-green-600 text-white hover:bg-green-500`}
                  onClick={onSources}
                >
                  选择其他线路
                </button>
                {failed && (
                  <button
                    type='button'
                    className={`${buttonClass} bg-white/15 hover:bg-white/25`}
                    onClick={retry}
                  >
                    重试当前线路
                  </button>
                )}
                {onReturn && (
                  <button
                    type='button'
                    className={`${buttonClass} bg-white/15 hover:bg-white/25`}
                    onClick={onReturn}
                  >
                    返回原线路
                  </button>
                )}
                <button
                  type='button'
                  className={`${buttonClass} underline`}
                  onClick={() => onDiagnosticsChange(true)}
                >
                  查看诊断
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {status === 'paused' && !failed && !resolving && (
        <div className='absolute inset-0 flex items-center justify-center'>
          <button
            type='button'
            className={`${buttonClass} pointer-events-auto bg-green-600`}
            onClick={onPlay}
          >
            {state.ready ? '继续播放' : '点击播放'}
          </button>
        </div>
      )}
      {notice && !failed && (
        <div className='pointer-events-auto absolute left-3 right-3 top-3 rounded-lg bg-black/80 p-3 text-sm md:right-auto md:max-w-lg'>
          <p role='status'>{notice}</p>
          <div className='mt-2 flex gap-3'>
            <button type='button' onClick={onRestart} className='underline'>
              从本集开头播放
            </button>
            {onReturn && (
              <button type='button' onClick={onReturn} className='underline'>
                返回原线路
              </button>
            )}
            <button
              type='button'
              onClick={onDismissNotice}
              className='ml-auto underline'
            >
              关闭
            </button>
          </div>
        </div>
      )}
      {diagnostics && (
        <section
          aria-label='播放诊断'
          className='pointer-events-auto absolute bottom-14 right-3 top-3 max-h-[calc(100%_-_4.5rem)] w-[min(340px,calc(100%_-_1.5rem))] overflow-y-auto rounded-xl border border-white/20 bg-gray-950/95 p-4 text-xs shadow-xl'
        >
          <div className='mb-3 flex items-center justify-between'>
            <h2 className='text-sm font-semibold'>播放诊断 · 当前集</h2>
            <button
              type='button'
              onClick={() => onDiagnosticsChange(false)}
              className='rounded p-1 underline'
            >
              关闭
            </button>
          </div>
          <dl className='grid grid-cols-2 gap-x-3 gap-y-2'>
            <dt>当前加载阶段</dt>
            <dd>{loadStageLabels[metrics.loadStage]}</dd>
            <dt>当前／最近分片已接收</dt>
            <dd>
              {state.engine === 'hls.js'
                ? value(metrics.requestBytes, ' KB', 1024)
                : '暂无分片样本'}
            </dd>
            <dt>距最近响应或数据进展</dt>
            <dd>{value(metrics.networkIdleMs, ' 秒', 1000)}</dd>
            {metrics.lastError && (
              <>
                <dt>最近加载错误</dt>
                <dd className='break-all'>
                  {metrics.lastError.details}
                  {metrics.lastError.httpStatus
                    ? ` · HTTP ${metrics.lastError.httpStatus}`
                    : ''}
                </dd>
              </>
            )}
            <dt>前方可连续播放</dt>
            <dd>
              {(metrics.bufferSeconds / Math.max(playbackRate, 0.1)).toFixed(1)}{' '}
              秒
            </dd>
            <dt>近期分片传输估计</dt>
            <dd>{value(metrics.throughputMbps, ' Mbps')}</dd>
            <dt>最近分片请求用时</dt>
            <dd>{value(metrics.fragmentLoadMs, ' 秒', 1000)}</dd>
            <dt>该分片媒体时长</dt>
            <dd>{value(metrics.fragmentDurationSeconds, ' 秒')}</dd>
            <dt>下载／播放耗时比</dt>
            <dd>{value(payloadRatio, ' 倍')}</dd>
            <dt>本次播放中断</dt>
            <dd>
              {metrics.rebufferCount} 次 ·{' '}
              {(metrics.rebufferMs / 1000).toFixed(1)} 秒
            </dd>
            <dt>当前故障等待</dt>
            <dd>{(metrics.faultElapsedMs / 1000).toFixed(1)} 秒</dd>
            <dt>主动恢复次数</dt>
            <dd>{metrics.recoveryAttempts}</dd>
            <dt>首帧等待</dt>
            <dd>{value(metrics.startupMs, ' 秒', 1000)}</dd>
            <dt>掉帧比例</dt>
            <dd>
              {metrics.dropRatio === null
                ? '暂无样本'
                : `${(metrics.dropRatio * 100).toFixed(2)}%`}
            </dd>
            <dt>媒体引擎</dt>
            <dd>{state.engine || '准备中'}</dd>
            <dt>后台媒体处理</dt>
            <dd>
              {
                {
                  requested: '已请求 Worker',
                  fallback: '主线程回退',
                  native: '浏览器原生',
                  unavailable: '不可用',
                }[metrics.workerStatus]
              }
            </dd>
          </dl>
          <p className='mt-3 leading-relaxed text-gray-400'>
            速度为近期已完成分片的平滑估计，不代表实时网速。首段仍有数据进展时会继续加载；响应间隔不单独代表卡顿。缓冲充足时暂停下载是正常行为，画质与倍速也影响所需带宽。
          </p>
          <button
            type='button'
            className={`${buttonClass} mt-3 bg-white/10`}
            onClick={async () => {
              try {
                const copied = await playback.copyDiagnostics();
                if (!copied) throw new Error('Clipboard unavailable');
                setCopyMessage('诊断已复制');
                setDiagnosticText('');
              } catch {
                setDiagnosticText(playback.exportDiagnostics());
                setCopyMessage('无法自动复制，请选择下方文本复制');
              }
            }}
          >
            复制诊断信息
          </button>
          <p role='status' className='mt-2 text-gray-300'>
            {copyMessage}
          </p>
          {!!diagnosticText && (
            <textarea
              aria-label='诊断信息'
              readOnly
              value={diagnosticText}
              onFocus={(event) => event.currentTarget.select()}
              className='mt-2 h-40 w-full rounded border border-gray-600 bg-black p-2 text-xs text-white'
            />
          )}
        </section>
      )}
    </div>
  );
}
