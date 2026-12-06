/** @jest-environment node */
/* eslint-env jest */
import { parsePlaySources } from '@/lib/play-source';
import type { PlayRecord, SearchResult } from '@/lib/types';

import {
  samePlaybackGroup,
  selectPlayGroup,
  selectRecordedPlayGroup,
  unavailablePlayGroup,
} from '../play-groups';
import { resolveResumeEpisode } from '../source-selection';

const detail = (playUrls: string, names: string): SearchResult => ({
  source: 'a',
  id: '1',
  source_name: '来源',
  title: '剧',
  year: '2026',
  poster: '',
  ...parsePlaySources(playUrls, names),
});

describe('independent upstream playback groups', () => {
  it('keeps all alternatives while preserving the former largest-HLS default', () => {
    const source = detail(
      '正片$https://a.example/watch$$$第1集$https://b.example/1.m3u8#第2集$https://b.example/2.m3u8$$$第1集$https://c.example/1.mp4',
      '网页$$$主线$$$MP4'
    );
    expect(source.play_source).toBe('主线');
    expect(source.play_groups).toHaveLength(3);
    const alternate = source.play_groups?.find((group) => group.name === 'MP4');
    expect(selectPlayGroup(source, alternate?.id)?.episodes).toEqual([
      'https://c.example/1.mp4',
    ]);
    expect(source.episodes).toHaveLength(2);
  });

  it('restores the same named group and episode after group/episode reordering and URL renewal', () => {
    const old = detail(
      '第1集$https://a.example/1.m3u8?token=old$$$第1集$https://b.example/1.m3u8#第2集$https://b.example/2.m3u8',
      'A$$$B'
    );
    const id = old.play_groups?.find((group) => group.name === 'B')?.id;
    const fresh = detail(
      '第2集$https://b.example/2.m3u8?token=new#第1集$https://b.example/1.m3u8?token=new$$$第1集$https://a.example/1.m3u8?token=new',
      'B$$$A'
    );
    const record = {
      play_group_id: id,
      play_source: 'B',
      episode_key: 'episode:2',
      index: 2,
    } as PlayRecord;
    const selected = selectRecordedPlayGroup(fresh, record);
    expect(selected?.play_group_id).toBe(id);
    expect(selected && resolveResumeEpisode(record, selected)).toMatchObject({
      index: 0,
      confirmed: true,
    });
    expect(selected?.episodes[0]).toContain('/2.m3u8?token=new');
  });

  it('does not substitute a new default when the selected group disappears', () => {
    const source = detail('第1集$https://a.example/1.m3u8', 'A');
    expect(selectPlayGroup(source, 'name:B')).toBeNull();
    expect(
      selectRecordedPlayGroup(source, { play_source: 'B' } as PlayRecord)
    ).toBeNull();
  });

  it('uses the stable group identity when a provider only changes display-name casing', () => {
    const source = detail('第1集$https://a.example/1.m3u8', 'HLS');
    expect(
      resolveResumeEpisode(
        {
          play_group_id: 'name:hls',
          play_source: 'hls',
          index: 1,
          episode_key: 'episode:1',
        } as PlayRecord,
        source
      )
    ).toMatchObject({ index: 0, confirmed: true });
  });

  it('does not use group ordinals when names are repeated or absent', () => {
    const a = '第1集$https://a.example/1.m3u8';
    const b = '第1集$https://b.example/1.m3u8';
    for (const names of ['同名$$$同名', '']) {
      const first = detail(`${a}$$$${b}`, names);
      const second = detail(`${b}$$$${a}`, names);
      const original = first.play_groups?.find((group) =>
        group.episodes[0].includes('a.example')
      );
      expect(original?.identity).toBe('fingerprint');
      expect(selectPlayGroup(second, original?.id)?.episodes).toEqual([
        'https://a.example/1.m3u8',
      ]);
    }
  });

  it('keeps groups separate in return snapshots even on the same site and film', () => {
    const source = detail(
      '第1集$https://a.example/1.m3u8$$$第1集$https://b.example/1.m3u8',
      'A$$$B'
    );
    const other = selectPlayGroup(source, source.play_groups?.[1].id);
    expect(other && samePlaybackGroup(source, other)).toBe(false);
    expect(samePlaybackGroup(source, source)).toBe(true);
  });

  it('bounds unavailable-group placeholders even when a direct-link episode is enormous', () => {
    const source = detail('第1集$https://a.example/1.m3u8', 'A');
    const placeholder = unavailablePlayGroup(
      source,
      'missing',
      undefined,
      1e15,
      'saved episode'
    );
    expect(placeholder.episodes).toHaveLength(10000);
    expect(placeholder.episode_titles).toHaveLength(10000);
    expect(placeholder.episodes.some(Boolean)).toBe(false);
    expect(source.episodes).toHaveLength(1);
  });
});
