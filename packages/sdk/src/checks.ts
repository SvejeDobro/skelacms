import type { OptionDescription } from '@skelacms/core';

// The pieces a response is checked with (plan repository, ADR 0134). They
// are here, and not in read-response.ts, so that the parts of the field
// types can use them too.

export type Json = Readonly<Record<string, unknown>>;
export type Check = (value: unknown) => boolean;

export function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const isString = (value: unknown): value is string => typeof value === 'string';
export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

export function isText(value: unknown): value is Readonly<Record<string, string>> {
  return isObject(value) && Object.values(value).every(isString);
}

export function isLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export const isWholeNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

/**
 * One check for every member of a type of the core, and for no other.
 *
 * **The keys are exactly the keys of the type.** A member that the core
 * adds to a description does not compile here until it has a check, and a
 * check for a member the core removed does not compile either. So the
 * checks cannot fall behind the description they read.
 */
export type Checks<Described> = {
  readonly [Member in keyof Required<Described>]: Check;
};

/** Whether every member of a value passes its check. A member that is not on the list is not looked at. */
export function passes(checks: Readonly<Record<string, Check>>, value: unknown): boolean {
  if (!isObject(value)) return false;
  return Object.entries(checks).every(([member, check]) => check(value[member]));
}

export const optional =
  (is: Check): Check =>
  (value) =>
    value === undefined || is(value);

export const listOf =
  (is: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(is);

export const OPTION_CHECKS = {
  value: isString,
  label: optional(isText),
} satisfies Checks<OptionDescription>;
