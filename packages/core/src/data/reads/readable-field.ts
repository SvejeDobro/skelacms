import type { FieldType } from '../../schema/field-definition.ts';

/** What a value of the field is, for the operators and the checks of a query. */
export type ReadableType = FieldType | SystemType;

/** What a system column holds: the id of a document, or a time. No field type (ADR 0146). */
export type SystemType = 'id' | 'time';

export interface ReadableField {
  /** The name a query uses: of the field, or `id`, `_createdAt`, `_updatedAt`, and in `published` `_publishedAt`. */
  readonly name: string;
  /** The column, from the storage model. */
  readonly column: string;
  readonly type: ReadableType;
  /** Whether the column is in the locale table. */
  readonly localized: boolean;
  /** The values of an enum. */
  readonly options?: readonly string[];
  /** The longest value of a `text` or a `slug`, in code points, when the definition limits it. */
  readonly maxLength?: number;
  /** The digits of a `decimal`: how many in all, and how many of them after the point. */
  readonly numeric?: { readonly precision: number; readonly scale: number };
}
