import { beforeEach, describe, expect, it } from '@jest/globals';

import type { SearchResult } from '@/lib/types';

import {
  getEpisodeUrl,
  recordSuccessfulSource,
  resolveEpisodeIndex,
  resolveEpisodeMatch,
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
});
