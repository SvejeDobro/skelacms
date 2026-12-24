// An instant: a moment in time, as the system times and a `datetime` hold
// it (plan repository, ADR 0069, 0152, 0162). It has one form everywhere,
// in and out, and this file is the only place that knows it: the check of
// a text here, and in instant-sql.ts the expression with which the database
// writes one.

/**
 * An instant as it is written, as the pattern a description of a write
 * states. That the moment exists is a rule no pattern states.
 */
export const INSTANT_PATTERN =
  '^([0-9]{4})-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$';

const FORM = new RegExp(INSTANT_PATTERN);

export const INSTANT_IN_WORDS = 'written in UTC with milliseconds, as 2026-01-31T12:00:00.000Z';

/**
 * Whether a text is an instant: UTC with exactly three decimals, a moment
 * that exists (no 30 February, no hour 24, no second 60), in the years 0001
 * to 9999. PostgreSQL has no year 0000, so a text with it would fail in the
 * database, where a caller's value must never fail.
 */
export function isInstant(text: string): boolean {
  const year = FORM.exec(text)?.[1];
  if (year === undefined || year === '0000') return false;
  const moment = new Date(text);
  return !Number.isNaN(moment.getTime()) && moment.toISOString() === text;
}

/** Whether what the database returned has the form `instantText` writes. For a row, not for input. */
export function hasInstantForm(value: unknown): value is string {
  return typeof value === 'string' && FORM.test(value);
}
