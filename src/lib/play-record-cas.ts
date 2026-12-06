import type { PlayRecord } from './types';

/** A single Redis operation protects both revision comparison and the write. */
export const PLAY_RECORD_CAS_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local current = raw and cjson.decode(raw) or nil
local revision = current and tonumber(current.revision) or 0
local expected = tonumber(ARGV[2])
local writer = ARGV[3]
local sequence = tonumber(ARGV[4])
local sameWriter = current and type(current.__sync) == 'table' and writer ~= '' and current.__sync.writer == writer
local previousSequence = sameWriter and tonumber(current.__sync.sequence) or 0
if sameWriter and sequence == previousSequence then
  return {1, raw}
end
if sameWriter and sequence < previousSequence then
  return {0, raw, 'superseded'}
end
if expected ~= revision and not (sameWriter and sequence > previousSequence and expected < revision) then
  return {0, raw or '', 'revision'}
end
local record = cjson.decode(ARGV[1])
record.revision = revision + 1
if writer ~= '' then
  record.__sync = {writer = writer, sequence = sequence}
else
  record.__sync = nil
end
local encoded = cjson.encode(record)
redis.call('SET', KEYS[1], encoded)
return {1, encoded}
`;

/** Do not expose internal writer tokens or allow a caller to supply them in a record. */
export function publicPlayRecord(value: unknown): PlayRecord | null {
  if (!value) return null;
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object') return null;
  const { __sync: _sync, ...record } = parsed as PlayRecord & {
    __sync?: unknown;
  };
  void _sync;
  return record as PlayRecord;
}
