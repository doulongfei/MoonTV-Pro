export const SEARCH_DEADLINE_MS = 12000;
export const SEARCH_CLIENT_DEADLINE_MS = 15000;

/** Metadata requests only; these are not video speed or availability scores. */
export interface SearchSummary {
  totalSources: number;
  successfulSources: number;
  failedSources: number;
  incompleteSources: number;
  successfulPages: number;
  failedPages: number;
  timedOutPages: number;
  cancelledPages: number;
  resultCount: number;
}

export interface SearchCompletion {
  partial: boolean;
  outcome?: 'complete' | 'partial' | 'unavailable';
  summary?: SearchSummary;
}

export function completeSearch(summary: SearchSummary): SearchCompletion {
  const partial = summary.incompleteSources > 0;
  return {
    partial,
    outcome:
      summary.totalSources > 0 && summary.successfulPages === 0
        ? 'unavailable'
        : partial
        ? 'partial'
        : 'complete',
    summary,
  };
}
