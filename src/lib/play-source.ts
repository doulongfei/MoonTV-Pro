import type { PlayGroup } from './types';

export interface ParsedPlaySource {
  episodes: string[];
  episode_titles: string[];
  play_source?: string;
  play_group_id?: string;
  play_groups?: PlayGroup[];
}

export interface PlaySourceParseOptions {
  /** XML has already applied its text/CDATA semantics; never decode it again. */
  decodeEntities?: boolean;
}

function decodeUrlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/g, '&')
    .replace(/&#x0*26;/gi, '&');
}

function httpUrl(
  value: string,
  options: PlaySourceParseOptions = {}
): string | null {
  const candidate =
    options.decodeEntities === false
      ? value.trim()
      : decodeUrlEntities(value.trim());
  try {
    const url = new URL(candidate);
    // Preserve signed media URLs exactly; metadata query normalization is separate.
    return /^https?:$/.test(url.protocol) ? candidate : null;
  } catch {
    return null;
  }
}

function isHlsUrl(value: string): boolean {
  return /\.m3u8$/i.test(new URL(value).pathname);
}

function fingerprint(value: string): string {
  let first = 2166136261;
  let second = 2246822507;
  for (let index = 0; index < value.length; index++) {
    first = Math.imul(first ^ value.charCodeAt(index), 16777619);
    second = Math.imul(second ^ value.charCodeAt(index), 3266489909);
  }
  return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
}

const groupName = (name: string) => name.normalize('NFKC').trim().toLowerCase();

/** Keep every group, with the former HLS-first default projection for old callers. */
export function parsePlaySources(
  playUrls: string | null = '',
  playFrom: string | null = '',
  options: PlaySourceParseOptions = {}
): ParsedPlaySource {
  const names = (typeof playFrom === 'string' ? playFrom : '').split('$$$');
  const rawGroups = (typeof playUrls === 'string' ? playUrls : '')
    .split('$$$')
    .map((group, index) => {
      const seen = new Set<string>();
      const entries: { url: string; title: string }[] = [];
      for (const item of group.split('#')) {
        const entry = item.trim();
        const separator = /^https?:\/\//i.test(entry) ? -1 : entry.indexOf('$');
        const title = separator < 0 ? '' : entry.slice(0, separator).trim();
        const url = httpUrl(
          separator < 0 ? entry : entry.slice(separator + 1),
          options
        );
        if (!url || seen.has(url)) continue;
        seen.add(url);
        entries.push({ url, title });
      }
      const hls = entries.filter(({ url }) => isHlsUrl(url));
      return {
        entries: hls.length ? hls : entries,
        hls,
        name: names[index]?.trim() || '',
      };
    })
    .filter((group) => group.entries.length > 0);
  if (!rawGroups.length) return { episodes: [], episode_titles: [] };
  const counts = new Map<string, number>();
  rawGroups.forEach(({ name }) =>
    counts.set(groupName(name), (counts.get(groupName(name)) || 0) + 1)
  );
  const seenIds = new Set<string>();
  const groups: PlayGroup[] = rawGroups
    .map<PlayGroup>(({ entries, name, hls }) => {
      const named = Boolean(name && counts.get(groupName(name)) === 1);
      const single = !name && rawGroups.length === 1;
      // Repeated/unnamed groups have no reliable upstream identity. Hash the exact
      // content rather than invent an ordinal that could resume another version.
      const id = named
        ? `name:${encodeURIComponent(groupName(name))}`
        : single
        ? 'single:default'
        : `content:${fingerprint(
            JSON.stringify([
              groupName(name),
              entries.map(({ url, title }) => [title, url]).sort(),
            ])
          )}`;
      return {
        id,
        name: name || '默认线路',
        identity: named ? 'named' : single ? 'single' : 'fingerprint',
        format: hls.length
          ? 'hls'
          : entries.every(({ url }) =>
              /\.(mp4|m4v|webm|og[gv]|mov)(?:$|[?#])/i.test(url)
            )
          ? 'file'
          : 'unknown',
        episodes: entries.map(({ url }) => url),
        episode_titles: entries.map(({ title }) => title),
      };
    })
    .filter((group) => {
      if (seenIds.has(group.id)) return false;
      seenIds.add(group.id);
      return true;
    });
  const hasHls = groups.some((group) => group.format === 'hls');
  const eligible = hasHls
    ? groups.filter((group) => group.format === 'hls')
    : groups;
  const selected = eligible.reduce((best, group) =>
    group.episodes.length > best.episodes.length ? group : best
  );
  return {
    episodes: selected.episodes,
    episode_titles: selected.episode_titles,
    ...(selected.identity !== 'single' ? { play_source: selected.name } : {}),
    play_group_id: selected.id,
    play_groups: groups,
  };
}

/** Legacy HTML extraction remains a single explicitly unidentified group. */
export function parseHlsUrlsFromText(
  text: string,
  options: PlaySourceParseOptions = {}
): ParsedPlaySource {
  const normalized =
    options.decodeEntities === false ? text : text.replace(/\\\//g, '/');
  const candidates = normalized.match(/https?:\/\/[^\s"'<>\\#]+/g) || [];
  const episodes = Array.from(
    new Set(
      candidates
        .map((url) => httpUrl(url, options))
        .filter((url): url is string => !!url && isHlsUrl(url))
    )
  );
  if (!episodes.length) return { episodes: [], episode_titles: [] };
  const group: PlayGroup = {
    id: 'single:html',
    name: '默认线路',
    identity: 'single',
    format: 'hls',
    episodes,
    episode_titles: episodes.map(() => ''),
  };
  return {
    episodes,
    episode_titles: group.episode_titles,
    play_group_id: group.id,
    play_groups: [group],
  };
}
