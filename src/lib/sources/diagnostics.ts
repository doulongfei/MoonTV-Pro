import { buildMacCmsUrl, parseMacCmsResponse } from '@/lib/maccms';
import { MacCmsXmlError } from '@/lib/maccms-xml';
import { createRequestScope, throwIfAborted } from '@/lib/request-control';
import {
  identifiedMacCmsItems,
  resolveSourceDetail,
  SourceDetailUnavailableError,
} from '@/lib/source-detail';
import { fetchSourceText } from '@/lib/source-transport';

import { SourceFetchError, validatePublicUrl } from './safe-fetch';
import type { DiagnosticStage, SourceDiagnostic } from './types';

export const SOURCE_DIAGNOSTIC_LIMITS = {
  samples: 3,
  requests: 8,
  timeoutMs: 24000,
  requestTimeoutMs: 8000,
} as const;

class DiagnosticBudgetError extends Error {}

/** Server metadata evidence only; no media body is downloaded by this check. */
export async function diagnoseSource(
  source: {
    api: string;
    version: number;
    detail?: string;
    key?: string;
    name?: string;
  },
  signal?: AbortSignal
): Promise<SourceDiagnostic> {
  const checkedAt = Date.now();
  const stages: DiagnosticStage[] = [];
  const scope = createRequestScope(signal, SOURCE_DIAGNOSTIC_LIMITS.timeoutMs);
  let stage: DiagnosticStage['stage'] = 'connection';
  let sampleTitle: string | undefined;
  let latencyMs: number | undefined;
  let sampleCount = 0;
  let requestCount = 0;
  let protocol: 'maccms-json' | 'maccms-xml' | undefined;
  const setStage = (value: DiagnosticStage) => {
    const index = stages.findIndex((entry) => entry.stage === value.stage);
    if (index < 0) stages.push(value);
    else stages[index] = value;
  };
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
  const options = {
    signal: scope.signal,
    timeoutMs: SOURCE_DIAGNOSTIC_LIMITS.requestTimeoutMs,
    beforeRequest: () => {
      throwIfAborted(scope.signal);
      if (requestCount >= SOURCE_DIAGNOSTIC_LIMITS.requests)
        throw new DiagnosticBudgetError(
          '达到本次检查请求上限，剩余样本尚未确认'
        );
      requestCount++;
    },
  };
  const terminal = (error: unknown) => {
    if (
      scope.signal.aborted ||
      error instanceof DiagnosticBudgetError ||
      (error instanceof MacCmsXmlError && error.blockFallback)
    )
      return true;
    if (error instanceof SourceDetailUnavailableError) return false;
    if (error instanceof SourceFetchError)
      return (
        error.code !== 'HTTP_ERROR' ||
        [401, 403, 429].includes(error.status ?? 0)
      );
    // Malformed payloads, access failures and timeouts are not repaired by
    // changing the sample or guessing another API action.
    return true;
  };
  try {
    const response = await fetchSourceText(
      buildMacCmsUrl(source.api, { query: '' }),
      'search',
      options
    );
    latencyMs = response.elapsedMs;
    setStage({
      stage,
      status: 'passed',
      message: '服务器连接成功',
      durationMs: latencyMs,
    });
    stage = 'protocol';
    const listing = parseMacCmsResponse(response.text);
    protocol = listing.format === 'xml' ? 'maccms-xml' : 'maccms-json';
    setStage({
      stage,
      status: 'passed',
      message: `符合 MacCMS ${
        listing.format === 'xml' ? 'XML' : 'JSON'
      } 列表格式`,
    });
    const seen = new Set<string>();
    const samples = identifiedMacCmsItems(listing)
      .filter((item) => {
        const id = String(item.vod_id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .slice(0, SOURCE_DIAGNOSTIC_LIMITS.samples);
    if (!samples.length) {
      setStage({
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

    let searchVerified = false;
    let lastFailure: unknown;
    for (const sample of samples) {
      throwIfAborted(scope.signal);
      sampleCount++;
      sampleTitle = sample.vod_name.slice(0, 100);
      try {
        if (!searchVerified) {
          stage = 'search';
          const search = parseMacCmsResponse(
            (
              await fetchSourceText(
                buildMacCmsUrl(source.api, {
                  query: Array.from(sample.vod_name.trim())
                    .slice(0, 30)
                    .join(''),
                }),
                'search',
                options
              )
            ).text
          );
          if (!identifiedMacCmsItems(search).length)
            throw new SourceDetailUnavailableError(
              '该样本搜索未返回有效影片，尚不能确认搜索可用'
            );
          searchVerified = true;
          setStage({ stage, status: 'passed', message: '搜索返回有效影片' });
        }
        stage = 'detail';
        const resolved = await resolveSourceDetail(
          {
            key: source.key || 'diagnostic',
            name: source.name || '接口样本',
            api: source.api,
            detail: source.detail,
          },
          String(sample.vod_id),
          options
        );
        if (resolved.format)
          protocol = resolved.format === 'xml' ? 'maccms-xml' : 'maccms-json';
        const play = resolved.result;
        const urls = (play.play_groups ?? []).flatMap(
          (group) => group.episodes
        );
        if (!urls.length)
          throw new SourceDetailUnavailableError(
            '详情没有受支持的 HTTP(S) 播放地址'
          );
        urls.slice(0, 5).forEach((url) => validatePublicUrl(url));
        setStage({
          stage,
          status: 'passed',
          message: `已抽查 ${sampleCount} 个独立影片；有效详情包含 ${
            play.play_groups?.length ?? 1
          } 条线路、${play.episodes.length} 集${
            resolved.usedHtmlFallback ? '（使用已配置的详情页兼容）' : ''
          }`,
        });
        setStage({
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
        if (terminal(error)) throw error;
        lastFailure = error;
        setStage({
          stage,
          status:
            error instanceof SourceDetailUnavailableError
              ? 'unknown'
              : 'failed',
          message: `样本 ${sampleCount}：${
            error instanceof Error ? error.message.slice(0, 150) : '尚未确认'
          }`,
        });
      }
    }
    const inconclusive = lastFailure instanceof SourceDetailUnavailableError;
    return {
      ...base(),
      status: inconclusive ? 'unknown' : 'failed',
      message: `已抽查 ${sampleCount} 个独立影片，尚未确认${
        searchVerified ? '可播放详情' : '搜索能力'
      }；${
        lastFailure instanceof Error
          ? lastFailure.message.slice(0, 120)
          : '稍后可重试'
      }`,
    };
  } catch (error) {
    const limited =
      scope.signal.aborted || error instanceof DiagnosticBudgetError;
    const message = limited
      ? signal?.aborted
        ? '检查已取消，未完成部分尚未确认'
        : '本次检查达到时间或请求上限，未完成部分尚未确认'
      : error instanceof Error
      ? error.message
      : '检查未完成';
    setStage({
      stage,
      status: limited ? 'unknown' : 'failed',
      message: message.slice(0, 180),
    });
    return {
      ...base(),
      status: limited ? 'unknown' : 'failed',
      message: limited
        ? message
        : `${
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
