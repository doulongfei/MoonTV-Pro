import type { PlayRecord } from '../types';

const record: PlayRecord = {
  title: '测试剧',
  source_name: '线路',
  cover: '',
  year: '2026',
  index: 2,
  total_episodes: 2,
  play_time: 100,
  total_time: 300,
  save_time: 10,
  search_title: '',
};

beforeEach(() => {
  localStorage.clear();
  (window as unknown as { RUNTIME_CONFIG: unknown }).RUNTIME_CONFIG = {
    STORAGE_TYPE: 'localstorage',
  };
});

it('retains completion in actual savePlayRecord writes, and a manual undo preserves newer playback time', async () => {
  const client = await import('../db.client');
  await client.savePlayRecord('a', 'one', {
    ...record,
    completed: true,
    completed_at: 20,
    completed_episodes: 2,
    completion_source: 'ended',
  });
  await client.savePlayRecord('a', 'one', { ...record, play_time: 150 });
  expect((await client.getAllPlayRecords())['a+one'].completed).toBe(true);
  const undo = await client.updatePlayRecordPresentation('a+one', {
    hidden_from_continue: true,
  });
  await client.savePlayRecord('a', 'one', { ...record, play_time: 180 });
  await expect(client.undoPlayRecordPresentation(undo)).resolves.toBe(true);
  expect((await client.getAllPlayRecords())['a+one']).toMatchObject({
    play_time: 180,
    completed: true,
    hidden_from_continue: false,
  });
});

it('undo skips a newer explicit status choice instead of overwriting it', async () => {
  const client = await import('../db.client');
  await client.savePlayRecord('a', 'one', record);
  const undo = await client.updatePlayRecordPresentation('a+one', {
    completed: true,
  });
  await client.savePlayRecord('a', 'one', {
    ...record,
    completed: false,
    play_time: 200,
  });
  await expect(client.undoPlayRecordPresentation(undo)).resolves.toBe(false);
  expect((await client.getAllPlayRecords())['a+one']).toMatchObject({
    completed: false,
    play_time: 200,
  });
});

it('a malformed local history is a retryable list error, not a renderable null collection', async () => {
  const client = await import('../db.client');
  localStorage.setItem('moontv_play_records', 'null');
  await expect(client.getAllPlayRecords({ strict: true })).rejects.toThrow(
    '本机观看记录'
  );
  await expect(client.getAllPlayRecords()).resolves.toEqual({});
});
