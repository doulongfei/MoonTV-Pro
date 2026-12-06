import { selectPlayGroup } from '@/lib/player/play-groups';
import { probePlaybackUrl, SourceProbeError } from '@/lib/player/probe';
import {
  getEpisodeUrl,
  resolveEpisodeMatch,
} from '@/lib/player/source-selection';
import type { SearchResult } from '@/lib/types';

const DETAIL_DEADLINE_MS = 15000;
let cancelActiveProbe: (() => void) | null = null;

async function refreshDetail(source: SearchResult, signal: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) controller.abort();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, DETAIL_DEADLINE_MS);
  try {
    if (signal.aborted) throw new SourceProbeError('aborted', '检测已取消');
    const query = new URLSearchParams({
      source: source.source,
      id: source.id,
      fresh: '1',
    });
    const response = await fetch(`/api/detail?${query}`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok)
      throw new SourceProbeError(
        'network',
        response.status === 410
          ? '这条线路已归档，请选择其他线路'
          : response.status === 401
          ? '登录已失效，请重新登录后检测'
          : '未能刷新播放地址，尚未检测视频；仍可直接尝试播放'
      );
    const detail = (await response.json()) as SearchResult;
    if (signal.aborted) throw new SourceProbeError('aborted', '检测已取消');
    if (controller.signal.aborted) throw new Error('detail request aborted');
    if (
      !detail ||
      detail.source !== source.source ||
      String(detail.id) !== String(source.id) ||
      !Array.isArray(detail.episodes)
    )
      throw new SourceProbeError('network', '线路详情不完整，尚未检测视频');
    const selected = selectPlayGroup(
      detail,
      source.play_group_id,
      source.play_source
    );
    if (!selected)
      throw new SourceProbeError(
        'media',
        '所选播放组已不可用，未进行视频检测；请重新选择线路'
      );
    return selected;
  } catch (error) {
    if (signal.aborted) throw new SourceProbeError('aborted', '检测已取消');
    if (timedOut)
      throw new SourceProbeError(
        'timeout',
        '刷新播放地址超时，尚未检测视频；仍可直接尝试播放'
      );
    if (error instanceof SourceProbeError) throw error;
    throw new SourceProbeError(
      'network',
      '未能刷新播放地址，尚未检测视频；仍可直接尝试播放'
    );
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

/** 一个明确的检测动作：刷新地址、重新对应本集，再检测该版本的视频片段。 */
export async function probeFreshSourceEpisode({
  source,
  current,
  currentIndex,
  requestedTitle,
  signal,
  onDetail,
}: {
  source: SearchResult;
  current: SearchResult;
  currentIndex: number;
  requestedTitle?: string;
  signal: AbortSignal;
  onDetail?: (detail: SearchResult, episodeIndex: number | null) => void;
}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) throw new SourceProbeError('aborted', '检测已取消');
  cancelActiveProbe?.();
  cancelActiveProbe = abort;
  signal.addEventListener('abort', abort, { once: true });
  try {
    const detail = await refreshDetail(source, controller.signal);
    if (controller.signal.aborted)
      throw new SourceProbeError('aborted', '检测已取消');
    const match = resolveEpisodeMatch(
      current,
      detail,
      currentIndex,
      requestedTitle
    );
    onDetail?.(detail, match.index);
    const url =
      match.index === null ? null : getEpisodeUrl(detail, match.index + 1);
    if (match.index === null || !url)
      throw new SourceProbeError(
        'media',
        '刷新后无法确认本集，未进行视频检测；请选择其他线路'
      );
    if (controller.signal.aborted)
      throw new SourceProbeError('aborted', '检测已取消');
    const result = await probePlaybackUrl(url, { signal: controller.signal });
    if (controller.signal.aborted)
      throw new SourceProbeError('aborted', '检测已取消');
    return { detail, episodeIndex: match.index, url, result };
  } catch (error) {
    if (controller.signal.aborted)
      throw new SourceProbeError('aborted', '检测已取消');
    throw error;
  } finally {
    if (cancelActiveProbe === abort) cancelActiveProbe = null;
    signal.removeEventListener('abort', abort);
  }
}
