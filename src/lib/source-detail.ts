import type { ApiSite } from '@/lib/config';
import type { SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';

import type { MacCmsItem, MacCmsResponse } from './maccms';
import { buildMacCmsUrl, parseMacCmsResponse } from './maccms';
import { MacCmsXmlError } from './maccms-xml';
import { parseHlsUrlsFromText, parsePlaySources } from './play-source';
import { throwIfAborted } from './request-control';
import type { SourceRequestOptions } from './source-transport';
import { fetchSourceText } from './source-transport';

export type IdentifiedMacCmsItem = MacCmsItem & { vod_id: string | number };

/** One unavailable or ambiguous film is not proof that an entire source is dead. */
export class SourceDetailUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceDetailUnavailableError';
  }
}

export function identifiedMacCmsItems(
  data: MacCmsResponse
): IdentifiedMacCmsItem[] {
  return data.list.filter(
    (item): item is IdentifiedMacCmsItem =>
      item &&
      (typeof item.vod_id === 'string' || typeof item.vod_id === 'number') &&
      /^[\w-]+$/.test(String(item.vod_id)) &&
      typeof item.vod_name === 'string' &&
      Boolean(item.vod_name.trim())
  );
}

/** Exact identity wins; only a single, unfiltered result may omit its identity. */
export function selectMacCmsDetailItem(
  data: MacCmsResponse,
  id: string
): MacCmsItem {
  const exact = data.list.find(
    (item) =>
      item.vod_id !== undefined &&
      item.vod_id !== null &&
      String(item.vod_id) === id
  );
  if (exact) return exact;
  const single =
    data.list.length === 1 && !data.discardedItems ? data.list[0] : undefined;
  if (single && (single.vod_id === undefined || single.vod_id === null))
    return single;
  throw new SourceDetailUnavailableError('获取到的详情内容无效');
}

export function toSearchResult(
  item: IdentifiedMacCmsItem,
  apiSite: ApiSite,
  format: 'json' | 'xml' = 'json'
): SearchResult {
  const parseOptions = { decodeEntities: format !== 'xml' };
  let playSource = parsePlaySources(
    item.vod_play_url,
    item.vod_play_from,
    parseOptions
  );
  if (!playSource.episodes.length && typeof item.vod_content === 'string')
    playSource = parseHlsUrlsFromText(item.vod_content, parseOptions);
  return {
    id: String(item.vod_id),
    title: item.vod_name.trim().replace(/\s+/g, ' '),
    poster: typeof item.vod_pic === 'string' ? item.vod_pic : '',
    ...playSource,
    source: apiSite.key,
    source_name: apiSite.name,
    source_state: apiSite.state || 'active',
    class: typeof item.vod_class === 'string' ? item.vod_class : undefined,
    year: String(item.vod_year || '').match(/\d{4}/)?.[0] || 'unknown',
    desc: cleanHtmlTags(
      typeof item.vod_content === 'string' ? item.vod_content : ''
    ),
    type_name: typeof item.type_name === 'string' ? item.type_name : undefined,
    douban_id:
      typeof item.vod_douban_id === 'number' &&
      Number.isFinite(item.vod_douban_id)
        ? item.vod_douban_id
        : undefined,
  };
}

export interface ResolvedSourceDetail {
  result: SearchResult;
  format?: 'json' | 'xml';
  usedHtmlFallback: boolean;
}

/** Uncached resolver shared by playback and administration, with identical fallback rules. */
export async function resolveSourceDetail(
  apiSite: ApiSite,
  id: string,
  options: SourceRequestOptions
): Promise<ResolvedSourceDetail> {
  // Transport errors retain their meaning; access rejection must not trigger an alternate page.
  const response = await fetchSourceText(
    buildMacCmsUrl(apiSite.api, { id }),
    'detail',
    options
  );
  throwIfAborted(options.signal);
  let apiError: unknown;
  let format: ResolvedSourceDetail['format'];
  try {
    const data = parseMacCmsResponse(response.text);
    format = data.format;
    const item = selectMacCmsDetailItem(data, id);
    const result = toSearchResult({ ...item, vod_id: id }, apiSite, format);
    if (result.episodes.length)
      return { result, format, usedHtmlFallback: false };
    apiError = new SourceDetailUnavailableError(
      '详情未提供可播放地址，请尝试其他来源'
    );
  } catch (error) {
    if (error instanceof MacCmsXmlError && error.blockFallback) throw error;
    apiError = error;
  }
  if (!apiSite.detail) throw apiError;
  throwIfAborted(options.signal);
  const detailUrl = `${
    apiSite.detail
  }/index.php/vod/detail/id/${encodeURIComponent(id)}.html`;
  const html = (await fetchSourceText(detailUrl, 'detail', options)).text;
  const playSource = parseHlsUrlsFromText(html);
  if (!playSource.episodes.length)
    throw new SourceDetailUnavailableError(
      '详情页未提供可播放地址，请尝试其他来源'
    );
  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const descMatch = html.match(
    /<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/
  );
  const coverMatch = html.match(/https?:\/\/[^"'\s<>]+?\.jpg(?:\?[^"'\s<>]*)?/);
  const yearMatch = html.match(/>(\d{4})</);
  return {
    result: {
      id,
      title: titleMatch ? titleMatch[1].trim() : '',
      poster: coverMatch?.[0] || '',
      ...playSource,
      source: apiSite.key,
      source_name: apiSite.name,
      source_state: apiSite.state || 'active',
      class: '',
      year: yearMatch?.[1] || 'unknown',
      desc: cleanHtmlTags(descMatch?.[1] || ''),
      type_name: '',
      douban_id: 0,
    },
    format,
    usedHtmlFallback: true,
  };
}
