import { beforeEach, describe, expect, it } from '@jest/globals';

import type { PlayRecord, SearchResult } from '@/lib/types';

import {
  episodeIdentityKey,
  getEpisodeLabel,
  getEpisodeNavigation,
  getEpisodeOrder,
  getEpisodeUrl,
  recordSuccessfulSource,
  resolveEpisodeIndex,
  resolveEpisodeMatch,
  resolveResumeEpisode,
  selectInitialSource,
  SOURCE_SUCCESS_TTL_MS,
  sourceKey,
} from '../source-selection';

function source(
  id: string,
  episodes = ['https://media.example/1.m3u8']
): SearchResult {
  return {
    id,
    source: id,
    title: '测试剧',
    year: '2026',
    source_name: id,
    poster: '',
    episodes,
  };
}

describe('source selection without background probes', () => {
  beforeEach(() => window.localStorage.clear());

  it('never substitutes episode one for a missing or invalid episode', () => {
    const candidate = source('a');
    expect(getEpisodeUrl(candidate, 2)).toBeNull();
    expect(getEpisodeUrl(candidate, 0)).toBeNull();
    expect(getEpisodeUrl(candidate, 1.5)).toBeNull();
    expect(
      selectInitialSource([candidate], {
        title: '测试剧',
        year: '2026',
        episodeNumber: 2,
      })
    ).toBeUndefined();
  });

  it('never automatically selects paused or archived sources, even with remembered success or an explicit preference', () => {
    const paused = { ...source('paused'), source_state: 'paused' as const };
    const archived = {
      ...source('archived'),
      source_state: 'archived' as const,
    };
    const active = source('active');
    const now = 1_800_000_000_000;
    recordSuccessfulSource({ ...paused, episodeNumber: 1 }, now);
    expect(
      selectInitialSource(
        [paused, archived, active],
        {
          title: '测试剧',
          year: '2026',
          episodeNumber: 1,
          preferredSource: 'paused',
          preferredId: 'paused',
        },
        now
      )?.source
    ).toBe('active');
    expect(
      selectInitialSource(
        [paused, archived],
        { title: '测试剧', year: '2026', episodeNumber: 1 },
        now
      )
    ).toBeUndefined();
  });

  it('keeps input order and honors an explicit source before remembered success', () => {
    const candidates = Object.freeze([source('first'), source('second')]);
    const now = 1_800_000_000_000;
    recordSuccessfulSource({ ...candidates[1], episodeNumber: 1 }, now);
    expect(
      window.localStorage.getItem('moontv:successful-sources:v1')
    ).not.toContain('.m3u8');
    const context = { title: '测试剧', year: '2026', episodeNumber: 1 };
    expect(selectInitialSource(candidates, context, now)?.id).toBe('second');
    expect(
      selectInitialSource(
        candidates,
        { ...context, preferredSource: 'first', preferredId: 'first' },
        now
      )?.id
    ).toBe('first');
    expect(candidates.map((candidate) => candidate.id)).toEqual([
      'first',
      'second',
    ]);
  });

  it('ignores old success, a different year or episode, and unavailable sources', () => {
    const candidates = [source('first'), source('second')];
    const now = 1_800_000_000_000;
    recordSuccessfulSource({ ...candidates[1], episodeNumber: 1 }, now);
    const context = { title: '测试剧', year: '2026', episodeNumber: 1 };
    expect(
      selectInitialSource(candidates, context, now + SOURCE_SUCCESS_TTL_MS)?.id
    ).toBe('first');
    expect(
      selectInitialSource(candidates, { ...context, year: '2025' }, now)?.id
    ).toBe('first');
    expect(selectInitialSource([candidates[0]], context, now)?.id).toBe(
      'first'
    );
    expect(
      selectInitialSource(candidates, { ...context, episodeNumber: 2 }, now)
    ).toBeUndefined();
    expect(selectInitialSource(candidates, context, now - 1)?.id).toBe('first');
  });

  it('uses unambiguous episode titles across different episode orderings', () => {
    const current = {
      episodes: ['a', 'b'],
      episode_titles: ['第01集', '第02集'],
    };
    const target = {
      episodes: ['b2', 'a2'],
      episode_titles: ['EP02', '第 1 集'],
    };
    expect(resolveEpisodeMatch(current, target, 0)).toEqual({
      index: 1,
      exact: true,
      reason: 'title',
    });
    expect(resolveEpisodeIndex(current, target, 1)).toBe(0);
  });

  it('does not silently match missing episodes, trailers or ambiguous titles', () => {
    const current = {
      episodes: ['a', 'b'],
      episode_titles: ['第1集', '第2集'],
    };
    expect(
      resolveEpisodeIndex(
        current,
        { episodes: ['a'], episode_titles: ['第1集'] },
        1
      )
    ).toBeNull();
    expect(
      resolveEpisodeIndex(
        current,
        { episodes: ['trailer'], episode_titles: ['第1集预告'] },
        0
      )
    ).toBeNull();
    expect(
      resolveEpisodeMatch(
        current,
        { episodes: ['a', 'b'], episode_titles: ['第1集', 'EP01'] },
        0
      ).reason
    ).toBe('ambiguous');
  });

  it('marks unlabeled positional matches as uncertain and rejects missing positions', () => {
    const current = {
      episodes: ['a', 'b'],
      episode_titles: ['第1集', '第2集'],
    };
    expect(resolveEpisodeMatch(current, { episodes: ['a2', 'b2'] }, 1)).toEqual(
      { index: 1, exact: false, reason: 'position' }
    );
    expect(resolveEpisodeIndex(current, { episodes: ['a2'] }, 1)).toBeNull();
    expect(resolveEpisodeIndex(current, { episodes: ['a2'] }, -1)).toBeNull();
  });

  it('does not collide source IDs containing separators', () => {
    expect(sourceKey('a-b', 'c')).not.toBe(sourceKey('a', 'b-c'));
  });

  it('keeps the requested episode available on another source when the current source has lost it', () => {
    const current = {
      episodes: ['a1', 'a2'],
      episode_titles: ['第1集', '第2集'],
    };
    const target = {
      episodes: ['b3', 'b1'],
      episode_titles: ['EP03', '第1集'],
    };
    expect(resolveEpisodeMatch(current, target, 2, '第3集')).toEqual({
      index: 0,
      exact: true,
      reason: 'title',
    });
    expect(
      resolveEpisodeMatch(current, { episodes: ['b1', 'b2', 'b3'] }, 2)
    ).toEqual({
      index: 2,
      exact: false,
      reason: 'position',
    });
  });

  it('resumes a stable episode identity after reordering and requires confirmation for legacy indices', () => {
    const detail = {
      ...source('a', ['third', 'first', 'second']),
      episode_titles: ['EP03', '第1集', '第2集'],
    };
    const saved: PlayRecord = {
      title: detail.title,
      source_name: detail.source_name,
      year: detail.year,
      cover: '',
      index: 3,
      total_episodes: 3,
      play_time: 120,
      total_time: 1200,
      save_time: 1,
      search_title: '',
      episode_title: '第03集',
      episode_key: episodeIdentityKey('第03集') || undefined,
      episode_identity_version: 1,
    };
    expect(resolveResumeEpisode(saved, detail)).toEqual({
      index: 0,
      confirmed: true,
      reason: 'identity',
    });
    expect(
      resolveResumeEpisode(
        { ...saved, episode_title: undefined, episode_key: undefined },
        detail
      )
    ).toEqual({
      index: 2,
      confirmed: false,
      reason: 'legacy-position',
    });
    expect(
      resolveResumeEpisode(saved, {
        ...detail,
        episode_titles: ['第1集', '第2集'],
      }).index
    ).toBeNull();
    expect(
      resolveResumeEpisode(
        { ...saved, play_source: 'cut-a' },
        { ...detail, play_source: 'cut-b' }
      ).reason
    ).toBe('version');
  });

  it('shows real episode labels and navigates unique numeric episodes in natural order without mutating the source', () => {
    const detail = {
      episodes: ['third', 'first', 'second'],
      episode_titles: ['EP03', '第1集', '第 02 集'],
    };
    expect(getEpisodeLabel(detail, 0)).toBe('EP03');
    expect(getEpisodeOrder(detail)).toEqual([1, 2, 0]);
    expect(getEpisodeNavigation(detail, 2)).toMatchObject({
      previousIndex: 1,
      previousLabel: '第1集',
      nextIndex: 0,
      nextLabel: 'EP03',
      order: 'numbered',
      hasMissingAdjacent: false,
    });
    expect(getEpisodeNavigation(detail, 0).nextIndex).toBeNull();
    expect(getEpisodeNavigation(detail, 1).previousIndex).toBeNull();
    expect(detail.episodes).toEqual(['third', 'first', 'second']);
  });

  it('does not jump across a missing numeric episode or an empty media address', () => {
    const detail = {
      episodes: ['fourth', 'first', 'second'],
      episode_titles: ['第4集', '第1集', '第2集'],
    };
    expect(getEpisodeNavigation(detail, 2)).toMatchObject({
      nextIndex: null,
      nextLabel: null,
      missingNext: true,
      hasMissingAdjacent: true,
    });
    expect(getEpisodeNavigation(detail, 0)).toMatchObject({
      nextIndex: null,
      missingNext: false,
      missingPrevious: true,
    });
    expect(
      getEpisodeNavigation(
        { episodes: ['one', ''], episode_titles: ['第1集', '第2集'] },
        0
      )
    ).toMatchObject({ nextIndex: null, missingNext: true });
    expect(getEpisodeNavigation(detail, -1).nextIndex).toBeNull();
  });

  it('keeps source order for ambiguous, mixed, dated and unlabeled lists', () => {
    for (const labels of [
      ['第2集', '第1集预告', '第1集'],
      ['第2集', 'EP02', '第1集'],
      ['20261205', '20261201', '20261203'],
      ['第2集', '', '第1集'],
      undefined,
    ]) {
      const detail = { episodes: ['a', 'b', 'c'], episode_titles: labels };
      expect(getEpisodeOrder(detail)).toEqual([0, 1, 2]);
      expect(getEpisodeNavigation(detail, 0)).toMatchObject({
        order: 'source',
        nextIndex: 1,
        nextLabel: labels?.[1] || '第 2 集',
      });
    }
  });
});
