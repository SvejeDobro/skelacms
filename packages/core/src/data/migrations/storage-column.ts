// What a column is declared with and what a CHECK enforces: the part of the
// storage model (storage-model.ts) that the parts of the field types name.
// In a module of its own so that they can, without a cycle.

export type ColumnType = 'uuid' | 'text' | 'date' | 'integer' | 'boolean' | 'timestamptz(3)';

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
  | { readonly rule: 'range'; readonly column: string; readonly min?: number; readonly max?: number };
