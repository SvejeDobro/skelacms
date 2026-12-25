import type { FilterOperator } from './filter-operator.ts';
import type { ReadableField } from './readable-field.ts';
import type { ObjectValue, ScalarValue, ValueByKind, ValueKind } from '../value-kind.ts';
import type { ValueCheck } from './value-check.ts';

/**
 * What a read knows of one type of value a query may name: of each field
 * type (plan repository, ADR 0146), and of the two types of a system column
 * (`system-read-parts.ts`). `READ_PARTS` holds them all.
 */
export interface ReadPart<Kind extends ValueKind> {
  /**
   * The kind of a value a query compares it with (ADR 0154): of its value,
   * or of one element when it holds a list. `checkValue` of a query checks
   * it first, for a value of a filter and for a value of a cursor alike.
   */
  readonly kind: Kind;
  /**
   * Whether its column holds a list of values of the kind (ADR 0180). A
   * filter then asks about the elements (ADR 0182), a row gives a list,
   * and no sort or cursor goes by it.
   */
  readonly isList: boolean;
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
   * (ADR 0165) or to `bigint` (`wholeNumber`; ADR 0168).
   */
  readonly comparedAs: 'bound' | 'numeric' | 'wholeNumber';
  /** Whether a row can be without a value of it. */
  readonly canBeEmpty: boolean;
  /**
   * For a type whose value is held in several columns (ADR 0171): how its
   * parts make a value and what a filter by them must keep. Undefined for
   * a value in one column.
   */
  readonly parts: ValueParts | undefined;
}

/** What a filter named of one field with parts: the operators it gave each part. */
export type NamedParts = ReadonlyMap<string, readonly FilterOperator[]>;

/**
 * How a read handles a value of several columns (plan repository,
 * ADR 0168, 0171). Each part is read, filtered and bound as a field of its
 * own (`parts` of a `ReadableField`); this says what they are together.
 */
export interface ValueParts {
  /**
   * The value, from its parts as a row holds them, or null when the field
   * holds none.
   *
   * @throws TypeError when the row holds some parts and not the others, which the table forbids
   */
  readonly joined: (parts: Readonly<Record<string, ScalarValue | null>>) => ObjectValue | null;
  /** The part a sort orders by and a cursor carries: the key of a value that is an object. */
  readonly sortedBy: string;
  /**
   * What is wrong with the parts a filter named together, if anything: the
   * part it is said at, the rule and a message.
   */
  readonly refusal: (
    field: ReadableField,
    named: NamedParts,
  ) => { readonly part: string; readonly rule: PartsRule; readonly message: string } | undefined;
}

/** The rules of a filter by parts. */
export type PartsRule = 'currency';

/**
 * The read part of a type of any kind. Its `kind` tells which. None is of
 * the kind `list`: nothing is compared with a whole list (ADR 0180), and a
 * part whose column holds one says the kind of an element.
 */
export type AnyReadPart = {
  readonly [Kind in Exclude<ValueKind, 'list'>]: ReadPart<Kind>;
}[Exclude<ValueKind, 'list'>];
