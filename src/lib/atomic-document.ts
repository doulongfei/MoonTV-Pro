import type { StoredDocument } from './types';

/** Kept separate so source maintenance never rewrites users or site settings. */
export function documentStorageKey(name: string): string {
  if (!/^[a-z][a-z0-9:-]{0,100}$/.test(name)) {
    throw new Error('Invalid document name');
  }
  return name === 'admin-config' ? 'admin:config' : `admin:${name}`;
}

export function parseStoredDocument<T>(
  value: unknown
): StoredDocument<T> | null {
  if (value === null || value === undefined || value === false) return null;
  const document = typeof value === 'string' ? JSON.parse(value) : value;
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('Invalid stored document');
  }
  const revision =
    (document as { schemaRevision?: unknown }).schemaRevision ?? 0;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0) {
    throw new Error('Invalid document revision');
  }
  return { ...document, schemaRevision: revision } as StoredDocument<T>;
}

export class AccountConflictError extends Error {
  constructor(readonly reason: 'exists' | 'missing') {
    super(reason === 'exists' ? '用户已存在' : '用户不存在');
  }
}

/** A legacy document without schemaRevision is revision zero, not an absent key.
 * Creation must use -1 so a late initializer cannot replace an existing legacy document.
 */
export const DOCUMENT_CAS_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local expected = tonumber(ARGV[1])
local revision = 0
if raw then
  local current = cjson.decode(raw)
  revision = tonumber(current.schemaRevision or 0)
  if not revision or revision < 0 or revision ~= math.floor(revision) then
    return redis.error_reply('Invalid document revision')
  end
end
if (expected == -1 and raw) or
   (expected ~= -1 and (not raw or expected ~= revision)) then
  return {0, raw or false}
end
local next = cjson.decode(ARGV[2])
if tonumber(next.schemaRevision) ~= revision + 1 then
  return redis.error_reply('Invalid next document revision')
end
local action = ARGV[3] or ''
if action == 'create' and redis.call('EXISTS', KEYS[2]) == 1 then
  return {0, raw or false, 'exists'}
end
if action == 'password' and redis.call('EXISTS', KEYS[2]) == 0 then
  return {0, raw or false, 'missing'}
end
if action == 'create' or action == 'password' then
  redis.call('SET', KEYS[2], ARGV[4])
elseif action == 'delete' then
  for i = 2, #KEYS do redis.call('DEL', KEYS[i]) end
end
-- Preserve JSON arrays, including empty arrays: Lua cjson re-encoding turns [] into {}.
redis.call('SET', KEYS[1], ARGV[2])
return {1, ARGV[2]}
`;
