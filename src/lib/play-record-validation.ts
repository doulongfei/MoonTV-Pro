import type { PlayRecord, PlayRecordWriteCondition } from './types';
import { hasControlCharacters } from './username';

export function parsePlayRecordKey(value: unknown): [string, string] | null {
  if (typeof value !== 'string' || value.length > 400) return null;
  const parts = value.split('+');
  return parts.length === 2 &&
    parts[0].length > 0 &&
    !hasControlCharacters(parts[0]) &&
    /^[\w-]+$/.test(parts[1])
    ? [parts[0], parts[1]]
    : null;
}

export function parsePlayRecordWrite(value: unknown): {
  key: string;
  record: PlayRecord;
  condition: PlayRecordWriteCondition;
} | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  if (
    !parsePlayRecordKey(body.key) ||
    !body.record ||
    typeof body.record !== 'object'
  )
    return null;
  const input = body.record as Record<string, unknown>;
  const text = (key: string, max = 1000) =>
    typeof input[key] === 'string' && (input[key] as string).length <= max;
  if (
    !text('title') ||
    !input.title ||
    !text('source_name') ||
    !input.source_name ||
    !text('cover', 8000) ||
    !text('year', 100) ||
    !Number.isInteger(input.index) ||
    Number(input.index) < 1 ||
    !Number.isInteger(input.total_episodes) ||
    Number(input.total_episodes) < Number(input.index) ||
    !Number.isFinite(input.play_time) ||
    Number(input.play_time) < 0 ||
    !Number.isFinite(input.total_time) ||
    Number(input.total_time) <= 0 ||
    !Number.isFinite(input.save_time) ||
    Number(input.save_time) < 0
  )
    return null;
  const expectedRevision = body.expectedRevision ?? input.revision ?? 0;
  if (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 0)
    return null;
  const writerId = body.writerId;
  const sequence = body.sequence;
  if (
    (writerId !== undefined || sequence !== undefined) &&
    (typeof writerId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(writerId) ||
      !Number.isSafeInteger(sequence) ||
      Number(sequence) < 1)
  )
    return null;
  for (const key of [
    'search_title',
    'episode_title',
    'episode_key',
    'play_source',
    'play_group_id',
  ]) {
    if (input[key] !== undefined && !text(key)) return null;
  }
  if (
    input.episode_identity_version !== undefined &&
    input.episode_identity_version !== 1
  )
    return null;
  for (const key of ['completed', 'hidden_from_continue']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean')
      return null;
  }
  if (
    input.completed_at !== undefined &&
    (!Number.isFinite(input.completed_at) || Number(input.completed_at) < 0)
  )
    return null;
  if (
    input.completed_episodes !== undefined &&
    (!Number.isSafeInteger(input.completed_episodes) ||
      Number(input.completed_episodes) < 1)
  )
    return null;
  if (
    input.completion_source !== undefined &&
    input.completion_source !== 'ended' &&
    input.completion_source !== 'manual'
  )
    return null;
  if (
    input.douban_id !== undefined &&
    (!Number.isSafeInteger(input.douban_id) || Number(input.douban_id) < 0)
  )
    return null;
  // Whitelist stored fields: private sync metadata always belongs to the server.
  const record: PlayRecord = {
    title: input.title as string,
    source_name: input.source_name as string,
    cover: input.cover as string,
    year: input.year as string,
    index: Number(input.index),
    total_episodes: Number(input.total_episodes),
    play_time: Number(input.play_time),
    total_time: Number(input.total_time),
    save_time: Number(input.save_time),
    search_title: (input.search_title as string) || '',
    ...(input.episode_title !== undefined
      ? { episode_title: input.episode_title as string }
      : {}),
    ...(input.episode_key !== undefined
      ? { episode_key: input.episode_key as string }
      : {}),
    ...(input.episode_identity_version === 1
      ? { episode_identity_version: 1 as const }
      : {}),
    ...(input.play_source !== undefined
      ? { play_source: input.play_source as string }
      : {}),
    ...(input.play_group_id !== undefined
      ? { play_group_id: input.play_group_id as string }
      : {}),
    ...(typeof input.completed === 'boolean'
      ? { completed: input.completed }
      : {}),
    ...(input.completed === true && input.completed_at !== undefined
      ? { completed_at: Number(input.completed_at) }
      : {}),
    ...(input.completed === true && input.completed_episodes !== undefined
      ? { completed_episodes: Number(input.completed_episodes) }
      : {}),
    ...(input.completed === true && input.completion_source !== undefined
      ? { completion_source: input.completion_source as 'ended' | 'manual' }
      : {}),
    ...(typeof input.hidden_from_continue === 'boolean'
      ? { hidden_from_continue: input.hidden_from_continue }
      : {}),
    ...(Number(input.douban_id) > 0
      ? { douban_id: Number(input.douban_id) }
      : {}),
  };
  return {
    key: body.key as string,
    record,
    condition: {
      expectedRevision: Number(expectedRevision),
      ...(writerId !== undefined
        ? { writerId: writerId as string, sequence: Number(sequence) }
        : {}),
    },
  };
}
