import { createHash } from 'node:crypto';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { MAX_SORTABLE_TEXT_LENGTH } from '../../schema/field-rules.ts';
import type { Perspective } from '../../schema/infer-document.ts';
import { isPlainObject } from '../shown-key.ts';
import { UUID_AS_STORED } from '../uuid.ts';
import { hasKind, type ScalarValue } from '../value-kind.ts';
import { checkValue } from './check-value.ts';
import { fitsASortKey, isSortable, MAX_SORT_KEYS, type SortKey } from './sort-key.ts';

/**
 * The cursor of a list (plan repository, ADR 0078, 0082).
 *
 * A cursor is input like any other. It is opaque and unsigned: base64url of
 * a small JSON document that holds the values of the sort keys of one row
 * and its id, which the same caller could have asked for with a filter. It
 * is read here as strictly as a filter is, before any statement is built,
 * and what does not pass is not a cursor: the caller of this module reports
 * one rule in one sentence, whatever was wrong.
 *
 * Security-critical. The rules it keeps:
 * - nothing of a cursor is used before all of it has passed;
 * - a value has the kind and the type of its sort field, checked by the
 *   function that checks a value of a filter (ADR 0154), and the id is a uuid as the database
 *   writes one;
 * - a cursor belongs to one list, by a fingerprint, and the cursor of
 *   another list is refused, not reinterpreted;
 * - reading never throws, whatever it is given.
 */

/** The version of the format. A cursor of another version is refused; a client starts the list again. */
const VERSION = 1;

/**
 * The most characters one code point of a value takes in the JSON of a
 * cursor: a control character is written as an escape of six characters
 * (a backslash, "u" and four digits), one byte each. A character outside
 * the BMP is one code point and four bytes of UTF-8; everything else is
 * less.
 */
const WORST_BYTES_PER_CODE_POINT = 6;

/** The JSON of a cursor without its values: version, fingerprint (SHA-256 in base64url), id (a uuid). */
const ENVELOPE_BYTES = JSON.stringify({
  v: VERSION,
  f: 'f'.repeat(43),
  k: [],
  id: '0'.repeat(36),
}).length;

/**
 * A cursor as text is at most this long. Not a number of its own: it is
 * what the longest cursor of the longest sort takes (ADR 0082), so every
 * row of every list that `checkQuery` accepts has a cursor. That is
 * `MAX_SORT_KEYS` values of `MAX_SORTABLE_TEXT_LENGTH` worst code points
 * each, with their quotes and commas, the envelope, and base64url on top.
 */
export const MAX_CURSOR_LENGTH = Math.ceil(
  ((ENVELOPE_BYTES +
    MAX_SORT_KEYS * (MAX_SORTABLE_TEXT_LENGTH * WORST_BYTES_PER_CODE_POINT + '"",'.length)) *
    4) /
    3,
);

/** Where a page starts: after the row with these values of the sort keys, without the last key, and this id. */
export interface CursorPosition {
  readonly values: readonly (ScalarValue | null)[];
  readonly id: string;
}

export interface ListIdentity {
  readonly collection: CollectionDefinition;
  readonly perspective: Perspective;
  readonly locale: string;
  /** Whether a missing translation falls back to the default locale (ADR 0079). */
  readonly fallback: boolean;
  /** The whole order, with `id` as its last key. */
  readonly sort: readonly SortKey[];
}

/**
 * What a cursor is bound to: the collection, the perspective, the locale,
 * the fallback setting and the sort. Not the filter (ADR 0078). It is no
 * secret and protects nothing; it keeps a cursor from being read as the
 * cursor of a list with another order, where its values would mean
 * something else.
 */
export function fingerprintOf(list: ListIdentity): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        VERSION,
        list.collection.id,
        list.perspective,
        list.locale,
        list.fallback,
        list.sort.map((key) => [key.field.name, key.direction]),
      ]),
    )
    .digest('base64url');
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEYS = ['f', 'id', 'k', 'v'];

/**
 * Reads what a caller sent as a cursor.
 *
 * @param sort the whole order of the list, with `id` as its last key
 * @returns the position, or `undefined` when this is not a cursor of this list; never throws
 */
export function readCursor(
  input: unknown,
  fingerprint: string,
  sort: readonly SortKey[],
): CursorPosition | undefined {
  if (typeof input !== 'string') return undefined;
  if (input.length === 0 || input.length > MAX_CURSOR_LENGTH) return undefined;
  if (!BASE64URL.test(input)) return undefined;
  const bytes = Buffer.from(input, 'base64url');
  // One text for one cursor: the decoder is lenient about what it skips.
  if (bytes.toString('base64url') !== input) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed)) return undefined;
  const keys = Object.keys(parsed).sort();
  if (keys.length !== KEYS.length || keys.some((key, index) => key !== KEYS[index])) {
    return undefined;
  }
  if (parsed['v'] !== VERSION) return undefined;
  if (parsed['f'] !== fingerprint) return undefined;

  const id: unknown = parsed['id'];
  if (typeof id !== 'string' || !UUID_AS_STORED.test(id)) return undefined;

  // A value for every key of the sort but the last, which is the id.
  const sent: unknown = parsed['k'];
  const fields = sort.slice(0, -1);
  if (sort.at(-1)?.field.type !== 'id') return undefined;
  if (!Array.isArray(sent) || sent.length !== fields.length) return undefined;
  const values: (ScalarValue | null)[] = [];
  for (const [index, key] of fields.entries()) {
    const value: unknown = sent[index];
    if (value === null) {
      values.push(null);
      continue;
    }
    const result = checkValue(key.field, value);
    // What the database wrote, as it wrote it: no value is rewritten on the way in.
    if (!result.ok || result.value !== value) return undefined;
    // And no longer than a value of a sort key can be (ADR 0081): the limit
    // of a value and the limit of the cursor come from the same number. It
    // is a limit of text: a number has a size of its own, which is smaller.
    if (!isSortable(key.field)) return undefined;
    if (hasKind('text', result.value) && !fitsASortKey(result.value)) return undefined;
    values.push(result.value);
  }
  return { values, id };
}

/**
 * The cursor of a row of a list.
 *
 * @returns the cursor, or `undefined` when the values do not make one that would be read back. For a row of a list that `checkQuery` accepted that does not happen: the limits are derived from what a sort key can hold.
 */
export function writeCursor(
  position: CursorPosition,
  fingerprint: string,
  sort: readonly SortKey[],
): string | undefined {
  const cursor = Buffer.from(
    JSON.stringify({ v: VERSION, f: fingerprint, k: position.values, id: position.id }),
    'utf8',
  ).toString('base64url');
  // Never hand out what would be refused.
  const read = readCursor(cursor, fingerprint, sort);
  const isSame =
    read?.id === position.id &&
    read.values.length === position.values.length &&
    read.values.every((value, index) => value === position.values[index]);
  if (!isSame) return undefined;
  return cursor;
}
