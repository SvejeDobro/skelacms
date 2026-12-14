import type { FilterOperator } from './filter-operator.ts';
import type { ReadableField } from './readable-field.ts';
import type { ValueCheck } from './value-check.ts';

/**
 * What a read knows of one type of value a query may name: of each field
 * type (plan repository, ADR 0146), and of the two types of a system column
 * (`system-read-parts.ts`). `READ_PARTS` holds them all.
 */
export interface ReadPart {
  /** Which operators a filter has for it (ADR 0075). */
  readonly operators: readonly FilterOperator[];
  /**
   * Holds a value a query compares the field with to the type. The value
   * is a string that is text and not too long: `checkValue` saw to it.
   */
  readonly checkValue: (field: ReadableField, input: string) => ValueCheck;
  /** Whether a list may be sorted by the field (ADR 0081). */
  readonly isSortable: (field: ReadableField) => boolean;
  /** Whether the empty string counts as no value, as it does for text (ADR 0079). */
  readonly emptyStringIsNoValue: boolean;
  /** Whether a sort orders it as the locale does (ADR 0077), not by the collation of its column. */
  readonly ordersByLocale: boolean;
  /** How the column is selected, so that the value comes back as the text a write takes. */
  readonly selectedAs: 'stored' | 'asDate' | 'asTime';
  /** Whether a row can be without a value of it. */
  readonly canBeEmpty: boolean;
}
