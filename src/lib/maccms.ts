import { MACCMS_XML_LIMITS, parseMacCmsXml } from './maccms-xml';

/** MacCMS metadata contract shared by playback and administrator checks. */
export interface MacCmsItem {
  vod_id?: string | number | null;
  vod_name: string;
  vod_pic?: string;
  vod_play_url?: string | null;
  vod_play_from?: string | null;
  vod_class?: string;
  vod_year?: string;
  vod_content?: string;
  vod_douban_id?: number;
  type_name?: string;
}
export interface MacCmsResponse {
  list: MacCmsItem[];
  format?: 'json' | 'xml';
  pagecount?: number | string;
  /** Prevent a filtered multi-item detail response becoming an ambiguous singleton. */
  discardedItems?: number;
}

function parseItem(value: unknown): MacCmsItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.vod_name !== 'string' || !raw.vod_name.trim()) return null;
  const id = raw.vod_id;
  if (
    id !== undefined &&
    id !== null &&
    !(
      ((typeof id === 'string' && id.length > 0) ||
        (typeof id === 'number' && Number.isSafeInteger(id))) &&
      /^[\w-]+$/.test(String(id))
    )
  )
    return null;
  const item: MacCmsItem = { vod_name: raw.vod_name };
  if (id === null || typeof id === 'string' || typeof id === 'number')
    item.vod_id = id;
  const textFields = [
    'vod_pic',
    'vod_play_url',
    'vod_play_from',
    'vod_class',
    'vod_content',
    'type_name',
  ] as const;
  for (const key of textFields) {
    const value = raw[key];
    if (typeof value === 'string') item[key] = value;
  }
  if (
    typeof raw.vod_year === 'string' ||
    (typeof raw.vod_year === 'number' && Number.isFinite(raw.vod_year))
  )
    item.vod_year = String(raw.vod_year);
  const doubanId =
    typeof raw.vod_douban_id === 'string' && /^\d+$/.test(raw.vod_douban_id)
      ? Number(raw.vod_douban_id)
      : raw.vod_douban_id;
  if (
    typeof doubanId === 'number' &&
    Number.isSafeInteger(doubanId) &&
    doubanId >= 0
  )
    item.vod_douban_id = doubanId;
  return item;
}

export function buildMacCmsUrl(
  endpoint: string,
  request: { query: string; page?: number } | { id: string }
): string {
  const url = new URL(endpoint);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    throw new Error('接口地址必须使用 HTTP 或 HTTPS，且不能包含登录凭据');
  url.hash = '';
  url.searchParams.set('ac', 'videolist');
  if ('id' in request) {
    url.searchParams.set('ids', request.id);
    url.searchParams.delete('wd');
    url.searchParams.delete('pg');
  } else {
    url.searchParams.set('wd', request.query);
    url.searchParams.delete('ids');
    url.searchParams.set(
      'pg',
      String(Math.max(1, Math.floor(request.page || 1)))
    );
  }
  return url.toString();
}

export function parseMacCmsResponse(text: string): MacCmsResponse {
  if (typeof text !== 'string') throw new Error('接口未返回可读取的文本');
  if (
    text.length > MACCMS_XML_LIMITS.bytes ||
    Buffer.byteLength(text, 'utf8') > MACCMS_XML_LIMITS.bytes
  )
    throw new Error('接口内容超过 2 MB 上限，已停止解析');
  const input = text.replace(/^\uFEFF/, '').trimStart();
  // An HTTP 200 login/home/error page is not an XML video API. Keep this
  // distinction ahead of the strict XML parser without relaxing its DTD rules.
  const opening = input
    .slice(0, 4096)
    .replace(/^(?:\s*<\?xml\b[^?]*\?>|\s*<!--[\s\S]*?-->)+/i, '')
    .trimStart();
  if (
    /^(?:<!doctype\s+html\b|<html(?:\s|>)|<head(?:\s|>)|<body(?:\s|>))/i.test(
      opening
    )
  )
    throw new Error(
      '接口返回了 HTML 网页，无法读取影片数据；请确认填写的是公开的 JSON/XML 采集接口，而不是网站首页或登录页'
    );
  const format = input.startsWith('<') ? 'xml' : 'json';
  let data: unknown;
  if (format === 'xml') data = parseMacCmsXml(input);
  else {
    try {
      data = JSON.parse(input);
    } catch {
      throw new Error(
        '接口未返回有效的 MacCMS JSON 或 XML；暂不支持网页解析接口'
      );
    }
  }
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    !Array.isArray((data as { list?: unknown }).list)
  )
    throw new Error('接口 JSON 缺少有效的影片列表，尚不能确认接口兼容');
  const raw = data as { list: unknown[]; pagecount?: unknown };
  const list = raw.list
    .map(parseItem)
    .filter((item): item is MacCmsItem => !!item);
  const discardedItems = raw.list.length - list.length;
  if (raw.list.length && !list.length)
    throw new Error('接口影片列表缺少有效的标题或影片编号，尚不能确认接口兼容');
  return {
    list,
    format,
    ...(typeof raw.pagecount === 'string' ||
    (typeof raw.pagecount === 'number' && Number.isFinite(raw.pagecount))
      ? { pagecount: raw.pagecount }
      : {}),
    ...(discardedItems ? { discardedItems } : {}),
  };
}
