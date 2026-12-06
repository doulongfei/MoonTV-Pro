import { describe, expect, it } from '@jest/globals';

import type { SearchResult } from '@/lib/types';

import {
  createSourceProbeObservation,
  getSourceProbeObservation,
  sourceObservationKey,
} from '../source-observations';

const source: SearchResult = {
  source: 'a',
  id: '1',
  title: '测试剧',
  source_name: '线路 A',
  year: '2026',
  poster: '',
  play_source: '版本一',
  episodes: [
    'https://video.example/1?token=a',
    'https://video.example/2?token=b',
  ],
  episode_titles: ['第1集', '第2集'],
};

describe('current-session source observations', () => {
  it('shares a result across panels and stable-identity reorderings only for the same URL and version', () => {
    const observation = createSourceProbeObservation(source, 1, {
      checkedAt: 123,
      error: '本集网络请求失败',
    });
    const key = sourceObservationKey(source, 1);
    if (!key || !observation) throw new Error('expected valid observation');
    const shared = new Map([[key, observation]]);
    expect(getSourceProbeObservation(shared, source, 1)).toBe(observation);
    const reordered = {
      ...source,
      episodes: [...source.episodes].reverse(),
      episode_titles: ['EP02', '第1集'],
    };
    expect(getSourceProbeObservation(shared, reordered, 0)).toBe(observation);
    expect(getSourceProbeObservation(shared, source, 0)).toBeUndefined();
    expect(
      getSourceProbeObservation(
        shared,
        { ...source, play_source: '另一版本' },
        1
      )
    ).toBeUndefined();
    expect(
      getSourceProbeObservation(
        shared,
        {
          ...source,
          episodes: [source.episodes[0], 'https://video.example/2?token=new'],
        },
        1
      )
    ).toBeUndefined();
  });

  it('does not let duplicate labels or equal URLs leak a result to another position', () => {
    const duplicate = {
      ...source,
      episodes: ['same', 'same'],
      episode_titles: ['第1集', 'EP01'],
    };
    expect(sourceObservationKey(duplicate, 0)).not.toBe(
      sourceObservationKey(duplicate, 1)
    );
    expect(sourceObservationKey(source, -1)).toBeNull();
    expect(sourceObservationKey(source, 2)).toBeNull();
    expect(
      createSourceProbeObservation(source, 2, { checkedAt: 1 })
    ).toBeNull();
  });
});
