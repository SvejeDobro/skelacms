import type { FilterOperator } from './filter-operator.ts';
import type { ReadableField } from './readable-field.ts';
import type { ValueByKind, ValueKind } from '../value-kind.ts';
import type { ValueCheck } from './value-check.ts';

/**
 * What a read knows of one type of value a query may name: of each field
 * type (plan repository, ADR 0146), and of the two types of a system column
 * (`system-read-parts.ts`). `READ_PARTS` holds them all.
 */
export interface ReadPart<Kind extends ValueKind> {
  /**
   * The kind of its value (ADR 0154). `checkValue` of a query checks it
   * first, for a value of a filter and for a value of a cursor alike.
   */
  readonly kind: Kind;
  /** Which operators a filter has for it (ADR 0075). */
  readonly operators: readonly FilterOperator[];
  /**
   * Holds a value a query compares the field with to the type. The value
   * is of the kind, and a text is text and not too long: `checkValue` saw
   * to it.
   */
  readonly checkValue: (field: ReadableField, input: ValueByKind[Kind]) => ValueCheck;
  /** Whether a list may be sorted by the field (ADR 0081). */
  readonly isSortable: (field: ReadableField) => boolean;
  /** Whether the empty string counts as no value, as it does for text (ADR 0079). */
  readonly emptyStringIsNoValue: boolean;
  /** Whether a sort orders it as the locale does (ADR 0077), not by the collation of its column. */
  readonly ordersByLocale: boolean;
  /** How the column is selected, so that the value comes back as the text a write takes. */
  readonly selectedAs: 'stored' | 'asDate' | 'asTime' | 'asText';
  /**
   * How a value that a filter or a cursor compares the column with stands
   * in the statement: as the parameter it is, whose type PostgreSQL takes
   * from the column, or as a text that the statement casts to `numeric`
   * (ADR 0165).
   */
  readonly comparedAs: 'bound' | 'numeric';
  /** Whether a row can be without a value of it. */
  readonly canBeEmpty: boolean;
}

/** The read part of a type of any kind. Its `kind` tells which. */
export type AnyReadPart = { readonly [Kind in ValueKind]: ReadPart<Kind> }[ValueKind];
