import type { FieldType } from '../../schema/field-definition.ts';

/** What a value of the field is, for the operators and the checks of a query. */
export type ReadableType = FieldType | SystemType | PartType | ListType;

/** What a system column holds: the id of a document, or a time. No field type (ADR 0146). */
export type SystemType = 'id' | 'time';

/**
 * What one part of a value of several columns holds (plan repository,
 * ADR 0168): the amount of money and its currency. No field type: a part
 * is filtered and bound as a field of its own, and no definition has one.
 */
export type PartType = 'amountPart' | 'currencyPart';

/**
 * What a field holds whose value is a list (plan repository, ADR 0180,
 * 0182): a list of options. No field type: a field type whose value may
 * be one or several is read as itself for one, and as this for several.
 */
export type ListType = 'optionList';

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
  /** The most elements a value that is a list has: also the most values an operator of its filter takes (ADR 0182). */
  readonly maxItems?: number;
  /** The longest value of a `text` or a `slug`, in code points, when the definition limits it. */
  readonly maxLength?: number;
  /** The digits of a `decimal`: how many in all, and how many of them after the point. */
  readonly numeric?: { readonly precision: number; readonly scale: number };
  /**
   * The parts of a value that is held in several columns, by the name a
   * filter gives them (ADR 0168, 0171). Each has a column of its own and
   * the name `<field>.<part>`. A field that has parts is selected, filtered
   * and sorted through them, never through its own column.
   */
  readonly parts?: ReadonlyMap<string, ReadableField>;
}
