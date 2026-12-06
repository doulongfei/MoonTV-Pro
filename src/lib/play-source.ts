export interface ParsedPlaySource {
  episodes: string[];
  /** Labels supplied by the source, aligned with episodes; an empty label is unknown. */
  episode_titles: string[];
  play_source?: string;
}

function decodeUrlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/g, '&')
    .replace(/&#x0*26;/gi, '&');
}

function httpUrl(value: string): string | null {
  const candidate = decodeUrlEntities(value.trim());
  try {
    const url = new URL(candidate);
    // Keep the original spelling: serializing a URL can change signed query strings.
    return /^https?:$/.test(url.protocol) ? candidate : null;
  } catch {
    return null;
  }
}

function isHlsUrl(value: string): boolean {
  return /\.m3u8$/i.test(new URL(value).pathname);
}

/** Parse MacCMS groups/episodes without truncating signed URLs at .m3u8. */
export function parsePlaySources(
  playUrls: string | null = '',
  playFrom: string | null = ''
): ParsedPlaySource {
  const names = (playFrom ?? '').split('$$$');
  const groups = (playUrls ?? '').split('$$$').map((group, index) => {
    const seen = new Set<string>();
    const entries: { url: string; title: string }[] = [];

    for (const item of group.split('#')) {
      const entry = item.trim();
      const separator = /^https?:\/\//i.test(entry) ? -1 : entry.indexOf('$');
      const title = separator < 0 ? '' : entry.slice(0, separator).trim();
      const url = httpUrl(separator < 0 ? entry : entry.slice(separator + 1));
      if (!url || seen.has(url)) continue;
      seen.add(url);
      entries.push({ url, title });
    }

    return { entries, hls: entries.filter(({ url }) => isHlsUrl(url)), index };
  });

  // Search and detail choose the same group. Never mix episodes from different groups.
  const hasHls = groups.some((group) => group.hls.length > 0);
  const selected = groups.reduce((best, group) => {
    const length = hasHls ? group.hls.length : group.entries.length;
    const bestLength = hasHls ? best.hls.length : best.entries.length;
    return length > bestLength ? group : best;
  }, groups[0]);
  const entries = hasHls ? selected.hls : selected.entries;
  const sourceName = names[selected.index]?.trim();

  return {
    episodes: entries.map(({ url }) => url),
    episode_titles: entries.map(({ title }) => title),
    ...(sourceName ? { play_source: sourceName } : {}),
  };
}

/** Fallback for sources exposing only an HTML detail page. Labels remain unknown. */
export function parseHlsUrlsFromText(text: string): ParsedPlaySource {
  const normalized = text.replace(/\\\//g, '/');
  const candidates = normalized.match(/https?:\/\/[^\s"'<>\\#]+/g) || [];
  const episodes = Array.from(
    new Set(
      candidates
        .map(httpUrl)
        .filter((url): url is string => !!url && isHlsUrl(url))
    )
  );
  return { episodes, episode_titles: episodes.map(() => '') };
}
