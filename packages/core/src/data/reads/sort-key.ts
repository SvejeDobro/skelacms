import type { ReadableField } from './readable-fields.ts';

/** One key of the order of a list. */
export interface SortKey {
  readonly field: ReadableField;
  readonly direction: 'asc' | 'desc';
}
