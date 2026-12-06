/* eslint-env jest */
import { act, fireEvent, render, screen } from '@testing-library/react';

import { recordSuccessfulSource } from '@/lib/player/source-selection';
import type { SearchResult } from '@/lib/types';

import VideoCard from '../VideoCard';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <span role='img' aria-label={alt} />,
}));
jest.mock('@/components/ImagePlaceholder', () => ({
  ImagePlaceholder: () => null,
}));
jest.mock('@/lib/utils', () => ({ processImageUrl: (value: string) => value }));
jest.mock('@/lib/db.client', () => ({
  isFavorited: jest.fn(async () => false),
  subscribeToDataUpdates: () => () => undefined,
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  saveFavorite: jest.fn(),
  deleteFavorite: jest.fn(),
  deletePlayRecord: jest.fn(),
}));

function film(source: string, id = source): SearchResult {
  return {
    source,
    id,
    title: '测试剧',
    source_name: source,
    year: '2026',
    poster: '',
    episodes: ['one.m3u8', 'two.m3u8', 'three.m3u8'],
  };
}

beforeEach(() => {
  mockPush.mockReset();
  localStorage.clear();
});

it('carries aggregate intent and its available recent successful source into the playback URL', async () => {
  const first = film('a');
  const recent = film('b');
  recordSuccessfulSource({ ...recent, episodeNumber: 3 });
  await act(async () => {
    render(<VideoCard from='search' items={[first, recent]} />);
  });
  fireEvent.click(screen.getByRole('img', { name: '测试剧' }));
  const url = new URL(mockPush.mock.calls[0][0], 'https://app.example');
  expect(url.searchParams.get('source')).toBe('b');
  expect(url.searchParams.get('prefer')).toBe('true');
  expect(url.searchParams.get('episode')).toBeNull();
});

it('keeps an explicit card source and safely encodes source and item identifiers', async () => {
  recordSuccessfulSource({ ...film('remembered'), episodeNumber: 3 });
  await act(async () => {
    render(
      <VideoCard
        from='favorite'
        title='测试剧'
        source='a&partner'
        id='id?x=1'
        year='2026'
      />
    );
  });
  fireEvent.click(screen.getByRole('img', { name: '测试剧' }));
  const url = new URL(mockPush.mock.calls[0][0], 'https://app.example');
  expect(url.searchParams.get('source')).toBe('a&partner');
  expect(url.searchParams.get('id')).toBe('id?x=1');
  expect(url.searchParams.get('prefer')).toBeNull();
});
