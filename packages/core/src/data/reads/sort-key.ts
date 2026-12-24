import { MAX_SORTABLE_TEXT_LENGTH } from '../../schema/field-rules.ts';
import type { ReadableField } from './readable-field.ts';
import { readPartOf } from './read-parts.ts';

export const MAX_SORT_KEYS = 3;

/** One key of the order of a list. */
export interface SortKey {
  readonly field: ReadableField;
  readonly direction: 'asc' | 'desc';
}

const codePoints = (text: string): number => Array.from(text).length;

/**
 * Whether a list may be sorted by a field (plan repository, ADR 0081). A
 * date, a time, an id and an enum always. A text only when no value of it is longer
 * than `MAX_SORTABLE_TEXT_LENGTH`: the value of a sort key goes into the
 * cursor, and a cursor has a limit. So the definition decides whether a
 * list can be paged, never the data.
 */
export function isSortable(field: ReadableField): boolean {
  return readPartOf(field).isSortable(field);
}

/**
 * What a list is ordered by when it is sorted by a field: the field, or
 * for a value of several columns the part its type names (plan repository,
 * ADR 0168). The key of every sort, the value of every cursor and the
 * fingerprint of a list go by what this returns.
 */
export function sortedBy(field: ReadableField): ReadableField {
  const part = readPartOf(field).parts?.sortedBy;
  if (part === undefined) return field;
  const key = field.parts?.get(part);
  if (key === undefined) throw new TypeError('A field with parts has the part its sort goes by.');
  return key;
}

/** Whether a value could be the value of a sort key of this type, by its length. */
export function fitsASortKey(value: string): boolean {
  return (
    value.length <= MAX_SORTABLE_TEXT_LENGTH * 2 && codePoints(value) <= MAX_SORTABLE_TEXT_LENGTH
  );
}
