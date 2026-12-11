/** How much of a key that a client wrote is repeated in a problem. */
const MAX_KEY_LENGTH_IN_A_PROBLEM = 64;

/**
 * A key as a problem may show it. The client wrote it, so it is cut short
 * and its control characters are removed before it reaches a message, a log
 * or an admin screen.
 */
export function shownKey(key: string): string {
  const cut = Array.from(key.slice(0, MAX_KEY_LENGTH_IN_A_PROBLEM * 2))
    .slice(0, MAX_KEY_LENGTH_IN_A_PROBLEM)
    .join('');
  return cut.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
}

/** Keys that change an object instead of naming anything. */
export const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
