import {
  formatWatchTime,
  groupWatchRecords,
  preserveRecordPresentation,
  watchStatus,
} from '../continue-watching';
import { parsePlayRecordWrite } from '../play-record-validation';
import type { PlayRecord } from '../types';

const record: PlayRecord = {
  title: '测试剧 第一季',
  source_name: '线路',
  cover: '',
  year: '2026',
  index: 8,
  total_episodes: 8,
  play_time: 45,
  total_time: 1800,
  save_time: 10,
  search_title: '测试剧',
  episode_title: '第八集',
};

it('groups reliable identities without mutating or deleting per-source resume records', () => {
  const records = {
    'a+one': record,
    'b+two': { ...record, save_time: 20, play_time: 120 },
  };
  const result = groupWatchRecords(records);
  expect(result).toHaveLength(1);
  expect(result[0].entries).toHaveLength(2);
  expect(result[0].current.key).toBe('b+two');
  expect(records['a+one'].play_time).toBe(45);
  expect(Object.keys(records)).toHaveLength(2);
});

it('never merges missing-year entries, different seasons, or conflicting authoritative ids', () => {
  expect(
    groupWatchRecords({
      'a+1': { ...record, year: '' },
      'b+2': { ...record, year: '' },
    })
  ).toHaveLength(2);
  expect(
    groupWatchRecords({
      'a+1': record,
      'b+2': { ...record, title: '测试剧 第二季' },
    })
  ).toHaveLength(2);
  expect(
    groupWatchRecords({
      'a+1': { ...record, douban_id: 100 },
      'b+2': { ...record, douban_id: 200 },
    })
  ).toHaveLength(2);
  expect(
    groupWatchRecords({
      'a+1': { ...record, douban_id: 100, total_episodes: 1 },
      'b+2': { ...record, douban_id: 100 },
    })
  ).toHaveLength(1);
});

it('keeps editions and conflicting episode identities separate, even for the same work id', () => {
  expect(
    groupWatchRecords({
      'a+one': { ...record, play_source: '完整版' },
      'b+two': { ...record, play_source: '剪辑版' },
    })
  ).toHaveLength(2);
  expect(
    groupWatchRecords({
      'a+one': {
        ...record,
        douban_id: 100,
        episode_identity_version: 1,
        episode_key: 'episode:8',
      },
      'b+two': {
        ...record,
        douban_id: 100,
        episode_identity_version: 1,
        episode_key: 'episode:10',
      },
    })
  ).toHaveLength(2);
  expect(
    groupWatchRecords({
      'a+one': { ...record, douban_id: 100 },
      'b+two': {
        ...record,
        douban_id: 100,
        title: `${record.title} 导演剪辑版`,
      },
    })
  ).toHaveLength(2);
});

it('an unfinished final episode is still continue-watching; explicit completion can be corrected', () => {
  expect(watchStatus(record)).toMatchObject({
    completed: false,
    label: '继续观看',
  });
  expect(watchStatus(record).detail).toBe('第八集 · 0:45 · 本集剩余 29:15');
  expect(
    watchStatus({ ...record, completed: true, completed_episodes: 8 })
  ).toMatchObject({ completed: true, label: '已看完现有集数' });
  expect(
    watchStatus({ ...record, completed: true, completed_episodes: 7 })
  ).toMatchObject({ completed: false, label: '有新集可继续' });
  expect(formatWatchTime(3661)).toBe('1:01:01');
});

it('hiding cards preserves all underlying records and a reopened source makes the work visible', () => {
  const hidden = { ...record, hidden_from_continue: true };
  expect(groupWatchRecords({ 'a+1': hidden, 'b+2': hidden })).toEqual([]);
  const visible = groupWatchRecords({
    'a+1': hidden,
    'b+2': { ...hidden, hidden_from_continue: false },
  });
  expect(visible[0].entries).toHaveLength(2);
  expect(visible[0].current.key).toBe('b+2');
});

it('keeps explicit completion on ordinary progress writes and clears it only on an explicit restart', () => {
  const complete: PlayRecord = {
    ...record,
    completed: true,
    completed_at: 100,
    completion_source: 'ended',
    completed_episodes: 8,
    hidden_from_continue: true,
    douban_id: 100,
  };
  expect(
    preserveRecordPresentation(complete, { ...record, play_time: 90 })
  ).toMatchObject({
    completed: true,
    completed_at: 100,
    completion_source: 'ended',
    completed_episodes: 8,
    play_time: 90,
    hidden_from_continue: true,
    douban_id: 100,
  });
  const restart = preserveRecordPresentation(complete, {
    ...record,
    completed: false,
    hidden_from_continue: false,
  });
  expect(restart.completed).toBe(false);
  expect(restart.completed_at).toBeUndefined();
  expect(restart.completion_source).toBeUndefined();
  expect(restart.completed_episodes).toBeUndefined();
  expect(restart.hidden_from_continue).toBe(false);
});

it('stores optional completion metadata without changing revision conditions or allowing invalid values', () => {
  const complete = {
    ...record,
    completed: true,
    completed_at: 100,
    completion_source: 'manual',
    completed_episodes: 8,
    hidden_from_continue: true,
    douban_id: 100,
  };
  const parsed = parsePlayRecordWrite({
    key: 'a+one',
    record: complete,
    expectedRevision: 9,
  });
  expect(parsed?.record).toMatchObject(complete);
  expect(parsed?.condition.expectedRevision).toBe(9);
  for (const patch of [
    { completed: 'true' },
    { completed_at: -1 },
    { completed_episodes: 0 },
    { completion_source: 'index' },
    { hidden_from_continue: 1 },
    { douban_id: '100' },
  ]) {
    expect(
      parsePlayRecordWrite({ key: 'a+one', record: { ...complete, ...patch } })
    ).toBeNull();
  }
  const restarted = parsePlayRecordWrite({
    key: 'a+one',
    record: { ...complete, completed: false },
  });
  expect(restarted?.record.completed_at).toBeUndefined();
});
