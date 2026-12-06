export function hasControlCharacters(value: string): boolean {
  return Array.from(value).some(
    (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
  );
}

/** Keep existing ordinary account keys; reject Redis patterns and namespace delimiters. */
export function isValidUsername(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value.trim() === value &&
    !/[:*?[\]\\]/.test(value) &&
    !hasControlCharacters(value)
  );
}

export const USERNAME_ERROR =
  '用户名须为 1–128 个字符，不能包含冒号、通配符、控制字符或首尾空格';

export function assertValidUsername(value: unknown): asserts value is string {
  if (!isValidUsername(value)) throw new Error(USERNAME_ERROR);
}

/** Old signed cookies cannot turn an unsafe legacy username into a Redis pattern. */
export function userNamespace(username: string): string {
  return isValidUsername(username)
    ? `u:${username}`
    : `u2:${encodeURIComponent(username)}`;
}

export function escapeRedisGlob(value: string): string {
  return value.replace(/[\\*?[\]]/g, '\\$&');
}
