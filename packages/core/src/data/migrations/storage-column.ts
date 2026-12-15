// What a column is declared with and what a CHECK enforces: the part of the
// storage model (storage-model.ts) that the parts of the field types name.
// In a module of its own so that they can, without a cycle.

export type ColumnType =
  | 'uuid'
  | 'text'
  | 'date'
  | 'integer'
  | 'bigint'
  | 'boolean'
  | 'timestamptz(3)';

/**
 * What a further column of a field may be called after the name of the
 * first: `price` and `price_currency` (plan repository, ADR 0156). A closed
 * list of lowercase words: nothing of a definition reaches a suffix. A type
 * that needs another adds it here, in its own pull request.
 */
export const COLUMN_SUFFIXES = ['currency'] as const;
export type ColumnSuffix = (typeof COLUMN_SUFFIXES)[number];

/** The collations a column may be declared with. A name from this list, never SQL text. */
export type ColumnCollation = 'C';

/** What a CHECK constraint enforces. A rule from this list, never SQL text. */
export type CheckRule =
  | { readonly rule: 'maxLength'; readonly column: string; readonly max: number }
  | { readonly rule: 'slugFormat'; readonly column: string }
  /** The column never holds the empty string: an empty text is no value (ADR 0097). */
  | { readonly rule: 'notEmpty'; readonly column: string }
  | { readonly rule: 'oneOf'; readonly column: string; readonly values: readonly string[] }
  /** The limits of a number, either or both: one constraint for the two (ADR 0154). */
  | { readonly rule: 'range'; readonly column: string; readonly min?: number; readonly max?: number }
  /**
   * The limits of an instant, either or both, each in the one form of an
   * instant (`2026-12-14T21:30:00.000Z`; ADR 0152, 0160). The name of the
   * constraint is that of `range`: a field has one or the other.
   */
  | {
      readonly rule: 'instantRange';
      readonly column: string;
      readonly min?: string;
      readonly max?: string;
    }
  /**
   * Every column of the list is empty or none is: the columns of one field
   * that mean something only together (ADR 0156). Two or more.
   */
  | { readonly rule: 'together'; readonly columns: readonly string[] };

/** The columns a CHECK names: one, or for `together` all of them. */
export function checkColumns(check: CheckRule): readonly string[] {
  return check.rule === 'together' ? check.columns : [check.column];
}
