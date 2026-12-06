import { buildMacCmsUrl, parseMacCmsResponse } from '@/lib/maccms';
import { parsePlaySources } from '@/lib/play-source';
import { createRequestScope } from '@/lib/request-control';

import { safeFetchText, validatePublicUrl } from './safe-fetch';
import type { DiagnosticStage, SourceDiagnostic } from './types';

/** Server-side metadata evidence only. A browser's network and decoder are a separate vantage point. */
export async function diagnoseSource(
  source: { api: string; version: number },
  signal?: AbortSignal
): Promise<SourceDiagnostic> {
  const checkedAt = Date.now();
  const stages: DiagnosticStage[] = [];
  const scope = createRequestScope(signal, 24000);
  let stage: DiagnosticStage['stage'] = 'connection';
  let sampleTitle: string | undefined;
  let latencyMs: number | undefined;
  let sampleCount = 0;
  let protocol: 'maccms-json' | 'maccms-xml' | undefined;
  const base = () => ({
    version: source.version,
    checkedAt,
    expiresAt: checkedAt + 24 * 60 * 60 * 1000,
    vantage: 'server' as const,
    stages,
    sampleCount,
    sampleTitle,
    latencyMs,
    playbackVerified: false as const,
    ...(protocol ? { protocol } : {}),
  });
  try {
    const response = await safeFetchText(
      buildMacCmsUrl(source.api, { query: '' }),
      { signal: scope.signal, timeoutMs: 8000 }
    );
    latencyMs = response.elapsedMs;
    stages.push({
      stage,
      status: 'passed',
      message: '服务器连接成功',
      durationMs: latencyMs,
    });
    stage = 'protocol';
    const listing = parseMacCmsResponse(response.text);
    protocol = listing.format === 'xml' ? 'maccms-xml' : 'maccms-json';
    stages.push({
      stage,
      status: 'passed',
      message: `符合 MacCMS ${
        listing.format === 'xml' ? 'XML' : 'JSON'
      } 列表格式`,
    });
    const sample = listing.list.find(
      (item) =>
        item &&
        typeof item.vod_name === 'string' &&
        item.vod_name.trim() &&
        ['string', 'number'].includes(typeof item.vod_id)
    );
    if (!sample) {
      stages.push({
        stage: 'search',
        status: 'unknown',
        message: '接口暂无可检查的影片，稍后可重试',
      });
      return {
        ...base(),
        status: 'unknown',
        message: '连接成功，暂无样本确认搜索与详情',
      };
    }
    sampleTitle = sample.vod_name.slice(0, 100);
    stage = 'search';
    const search = parseMacCmsResponse(
      (
        await safeFetchText(
          buildMacCmsUrl(source.api, { query: sampleTitle.slice(0, 30) }),
          { signal: scope.signal, timeoutMs: 8000 }
        )
      ).text
    );
    if (
      !search.list.some(
        (item) =>
          item &&
          typeof item.vod_name === 'string' &&
          ['string', 'number'].includes(typeof item.vod_id)
      )
    ) {
      throw new Error('搜索未返回有效影片，暂不能确认可用');
    }
    stages.push({ stage, status: 'passed', message: '搜索返回有效影片' });
    stage = 'detail';
    const detail = parseMacCmsResponse(
      (
        await safeFetchText(
          buildMacCmsUrl(source.api, { id: String(sample.vod_id) }),
          { signal: scope.signal, timeoutMs: 8000 }
        )
      ).text
    );
    const item = detail.list.find(
      (entry) => entry && String(entry.vod_id) === String(sample.vod_id)
    );
    if (
      !item ||
      typeof item.vod_name !== 'string' ||
      typeof item.vod_play_url !== 'string'
    )
      throw new Error('影片详情缺少有效的集数和播放地址');
    const play = parsePlaySources(item.vod_play_url, item.vod_play_from, {
      decodeEntities: detail.format !== 'xml',
    });
    const urls = (play.play_groups ?? []).flatMap((group) => group.episodes);
    if (!urls.length) throw new Error('详情没有受支持的 HTTP(S) 播放地址');
    urls.slice(0, 5).forEach((url) => validatePublicUrl(url));
    sampleCount = 1;
    stages.push({
      stage,
      status: 'passed',
      message: `详情包含 ${play.play_groups?.length ?? 1} 条线路、${
        play.episodes.length
      } 集`,
    });
    stages.push({
      stage: 'media',
      status: 'unknown',
      message: '播放未验证；服务器检查不代表你的浏览器可以流畅播放',
    });
    return {
      ...base(),
      status: 'passed',
      message: '接口检查通过 · 播放未验证',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '检查未完成';
    stages.push({ stage, status: 'failed', message: message.slice(0, 180) });
    return {
      ...base(),
      status: 'failed',
      message: `${
        stage === 'connection'
          ? '连接'
          : stage === 'protocol'
          ? '协议'
          : stage === 'search'
          ? '搜索'
          : '详情'
      }检查失败：${message.slice(0, 140)}`,
    };
  } finally {
    scope.dispose();
  }
}
