/* eslint-env jest */
import { buildSearchSections } from '@/lib/search-presentation';
import type { SearchResult } from '@/lib/types';

function film(
  id: string,
  title: string,
  extra: Partial<SearchResult> = {}
): SearchResult {
  return {
    id,
    source: id,
    source_name: id,
    title,
    year: '2026',
    poster: '',
    episodes: ['one.m3u8', 'two.m3u8'],
    ...extra,
  };
}

it('ranks title evidence while retaining alternate titles and unrelated provider results', () => {
  const items = [
    film('sports', 'NBA 总决赛'),
    film('exact', '疾风劲草'),
    film('season', '疾风劲草 第二季'),
    film('alias', 'Strong Grass', { desc: '又名：疾风劲草。' }),
    film('unknown-alias', 'The Storm'),
  ];
  const sections = buildSearchSections(items, '疾风劲草', false);
  expect(sections.exact.map((group) => group.items[0].id)).toEqual(['exact']);
  expect(sections.related.map((group) => group.items[0].id)).toEqual([
    'season',
    'alias',
  ]);
  expect(sections.other.map((group) => group.items[0].id)).toEqual([
    'sports',
    'unknown-alias',
  ]);
  expect(
    Object.values(sections).flatMap((groups) =>
      groups.flatMap((group) => group.items)
    )
  ).toHaveLength(items.length);
});

it('normalizes width, case and punctuation and supports query years without accepting one shared token', () => {
  const items = [
    film('exact', 'Ｍｙ　Ｓｈｏｗ！'),
    film('other', 'My Other Film'),
  ];
  expect(buildSearchSections(items, 'my show', false).exact).toHaveLength(1);
  const withYear = buildSearchSections(items, 'show my 2026', false);
  expect(withYear.related.map((group) => group.items[0].id)).toEqual(['exact']);
  expect(withYear.other.map((group) => group.items[0].id)).toEqual(['other']);
});

it('merges matching sources while preserving year, season and explicit content type', () => {
  const items = [
    film('new-episode', '疾风劲草', {
      type_name: '国产剧',
      episodes: ['one.m3u8'],
    }),
    film('full-season', '疾风劲草', { type_name: '电视剧' }),
    film('older', '疾风劲草', { year: '2020', type_name: '电视剧' }),
    film('movie', '疾风劲草', {
      type_name: '剧情片',
      episodes: ['movie.m3u8'],
    }),
    film('season-two', '疾风劲草 第二季', { type_name: '电视剧' }),
  ];
  const sections = buildSearchSections(items, '疾风劲草', true);
  expect(sections.exact).toHaveLength(3);
  expect(sections.exact[0].items.map((item) => item.id)).toEqual([
    'new-episode',
    'full-season',
  ]);
  expect(sections.related[0].items[0].id).toBe('season-two');
  expect(buildSearchSections(items, '疾风劲草', false).exact).toHaveLength(4);
});
