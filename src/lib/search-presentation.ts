import type { SearchResult } from '@/lib/types';

export type SearchRelevance = 'exact' | 'related' | 'other';

export interface SearchResultGroup {
  key: string;
  items: SearchResult[];
  relevance: SearchRelevance;
}

export type SearchSections = Record<SearchRelevance, SearchResultGroup[]>;

/** Keep season/version words and digits; only normalize writing conventions. */
function normalizeTitle(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s.:：·•・,，。!?！？'"“”‘’()（）[\]【】《》〈〉/\\_—-]+/g, '');
}

function resultKind(item: SearchResult): string {
  const type = item.type_name || '';
  if (/综艺|variety/i.test(type)) return 'show';
  if (/动漫|动画|animation/i.test(type)) return 'animation';
  if (/电影|片|movie|film/i.test(type)) return 'movie';
  if (/剧|series|drama|\btv\b/i.test(type)) return 'tv';
  return item.episodes.length === 1 ? 'movie' : 'tv';
}

function relevance(item: SearchResult, query: string): SearchRelevance {
  const title = normalizeTitle(item.title);
  const normalizedQuery = normalizeTitle(query);
  if (!normalizedQuery) return 'other';
  if (title === normalizedQuery) return 'exact';
  if (title.includes(normalizedQuery)) return 'related';

  // A year or a reordered phrase should not hide a useful title match. All
  // meaningful query tokens must occur; a single shared word is insufficient.
  const tokens = query
    .normalize('NFKC')
    .toLowerCase()
    .split(/[\s.:：·•・,，。!?！？'"“”‘’()（）[\]【】《》〈〉/\\_—-]+/)
    .filter((token) => token && !/^(?:19|20)\d{2}$/.test(token));
  if (
    tokens.length > 0 &&
    tokens.every((token) => title.includes(normalizeTitle(token)))
  ) {
    return 'related';
  }

  // Providers sometimes put an alternate/translated title in their synopsis.
  // This is weaker evidence, so it never becomes an exact title match.
  if (
    normalizedQuery.length >= 2 &&
    item.desc &&
    normalizeTitle(item.desc).includes(normalizedQuery)
  ) {
    return 'related';
  }
  return 'other';
}

const relevanceOrder: Record<SearchRelevance, number> = {
  exact: 0,
  related: 1,
  other: 2,
};

/**
 * Presentation only: preserve every valid upstream result, including possible
 * aliases we cannot establish from the available metadata. Within each tier,
 * keep arrival order instead of repeatedly sorting cards during streaming.
 */
export function buildSearchSections(
  results: readonly SearchResult[],
  submittedQuery: string,
  aggregate: boolean
): SearchSections {
  const groups = new Map<string, SearchResultGroup>();
  results.forEach((item) => {
    const key = aggregate
      ? JSON.stringify([
          normalizeTitle(item.title),
          item.year || 'unknown',
          resultKind(item),
        ])
      : JSON.stringify([item.source, item.id]);
    const tier = relevance(item, submittedQuery);
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
      if (relevanceOrder[tier] < relevanceOrder[existing.relevance]) {
        existing.relevance = tier;
      }
    } else groups.set(key, { key, items: [item], relevance: tier });
  });

  const sections: SearchSections = { exact: [], related: [], other: [] };
  groups.forEach((group) => sections[group.relevance].push(group));
  return sections;
}
