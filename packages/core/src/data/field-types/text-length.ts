import type { Found } from '../writes/write-rule.ts';

/** Counted in code points, as the config validator and PostgreSQL count. */
export function lengthOf(value: string): number {
  return Array.from(value).length;
}

/** What a text and a slug share: a value longer than the limit of its field is refused. */
export function tooLong(
  name: string,
  length: number,
  maxLength: number | undefined,
): Found | undefined {
  return maxLength !== undefined && length > maxLength
    ? { rule: 'maxLength', message: `"${name}" is longer than ${maxLength} characters.` }
    : undefined;
}
