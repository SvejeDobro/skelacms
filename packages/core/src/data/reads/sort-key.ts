import { MAX_SORTABLE_TEXT_LENGTH } from '../../schema/field-rules.ts';
import type { ReadableField } from './readable-fields.ts';

export const MAX_SORT_KEYS = 3;

/** One key of the order of a list. */
export interface SortKey {
  readonly field: ReadableField;
  readonly direction: 'asc' | 'desc';
}

const codePoints = (text: string): number => Array.from(text).length;

/**
 * Whether a list may be sorted by a field (plan repository, ADR 0081). A
 * date, a time and an id always. A text only when no value of it is longer
 * than `MAX_SORTABLE_TEXT_LENGTH`: the value of a sort key goes into the
 * cursor, and a cursor has a limit. So the definition decides whether a
 * list can be paged, never the data.
 */
export function isSortable(field: ReadableField): boolean {
  switch (field.type) {
    case 'text':
    case 'slug':
      return field.maxLength !== undefined && field.maxLength <= MAX_SORTABLE_TEXT_LENGTH;
    case 'enum':
      return (field.options ?? []).every(
        (option) => codePoints(option) <= MAX_SORTABLE_TEXT_LENGTH,
      );
    case 'date':
    case 'time':
    case 'id':
      return true;
  }
}

/** Whether a value could be the value of a sort key of this type, by its length. */
export function fitsASortKey(value: string): boolean {
  return (
    value.length <= MAX_SORTABLE_TEXT_LENGTH * 2 && codePoints(value) <= MAX_SORTABLE_TEXT_LENGTH
  );
}
