// What a column is declared with and what a CHECK enforces: the part of the
// storage model (storage-model.ts) that the parts of the field types name.
// In a module of its own so that they can, without a cycle.

export type ColumnType = PlainColumnType | NumericColumnType;

/** The column types that have no parameter of a definition. */
export type PlainColumnType =
  | 'uuid'
  | 'text'
  | 'date'
  | 'integer'
  | 'bigint'
  | 'boolean'
  | 'timestamptz(3)'
  /** One JSON value, whole (ADR 0151, 0174). No index, no unique and no sort goes by it. */
  | 'jsonb'
  /**
   * A list of texts (ADR 0181): the options of an enum with `multiple`.
   * Never compared whole; a filter asks about its elements, and the one
   * index that serves it is a GIN index (ADR 0182).
   */
  | 'text[]';

/**
 * `numeric(precision,scale)`, written without a space: the one column type
 * with parameters (plan repository, ADR 0150). The type of TypeScript is
 * wider than the rule; {@link numericOf} holds the rule.
 */
export type NumericColumnType = `numeric(${number},${number})`;

export interface Numeric {
  /** Every digit of a value: 1 to 38. */
  readonly precision: number;
  /** The digits after the point: 0 to `precision`. */
  readonly scale: number;
}

const NUMERIC = /^numeric\(([1-9][0-9]?),(0|[1-9][0-9]?)\)$/;

export const isNumericColumnType = (type: string): type is NumericColumnType =>
  type.startsWith('numeric(');

/**
 * The precision and the scale of a column type, or nothing when the type
 * is not a `numeric` written exactly as a model writes one, with a
 * precision from 1 to 38 and a scale from 0 to the precision.
 */
export function numericOf(type: string): Numeric | undefined {
  const found = NUMERIC.exec(type);
  if (found === null) return undefined;
  const [precision, scale] = [Number(found[1]), Number(found[2])];
  return precision <= 38 && scale <= precision ? { precision, scale } : undefined;
}

/**
 * The column type of a precision and a scale.
 *
 * @throws RangeError when they are not a precision from 1 to 38 and a scale from 0 to it
 */
export function numericColumnType(precision: number, scale: number): NumericColumnType {
  const type: NumericColumnType = `numeric(${precision},${scale})`;
  if (numericOf(type) === undefined) {
    throw new RangeError('A numeric column has a precision from 1 to 38 and a scale from 0 to it.');
  }
  return type;
}

/**
 * Whether a `numeric` column can become another with no row refusing and
 * no stored value changing (plan repository, ADR 0164): as many digits
 * after the point or more, and as many before it or more. A smaller scale
 * is never safe: PostgreSQL rounds the rows and says nothing.
 *
 * False for two types that are not both `numeric`, and for the same type.
 */
export function numericHoldsEveryValueOf(from: string, to: string): boolean {
  const [before, after] = [numericOf(from), numericOf(to)];
  if (before === undefined || after === undefined || from === to) return false;
  return (
    after.scale >= before.scale &&
    after.precision - after.scale >= before.precision - before.scale
  );
}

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

/**
 * How every value of a column is carried into another type, where the
 * value changes its shape (plan repository, ADR 0183). A name from this
 * list, never SQL text: the generator writes the expression of each.
 *
 * `listOfOne`: a value becomes a list that holds it alone, and no value
 * stays no value.
 */
export type ColumnCarry = 'listOfOne';

/** What a CHECK constraint enforces. A rule from this list, never SQL text. */
export type CheckRule =
  | { readonly rule: 'maxLength'; readonly column: string; readonly max: number }
  | { readonly rule: 'slugFormat'; readonly column: string }
  /** The column never holds the empty string: an empty text is no value (ADR 0097). */
  | { readonly rule: 'notEmpty'; readonly column: string }
  | { readonly rule: 'oneOf'; readonly column: string; readonly values: readonly string[] }
  /**
   * Every element of a list is one of the values (ADR 0181): `col <@ ARRAY[…]`.
   * It also refuses a NULL element, which is contained in nothing.
   */
  | { readonly rule: 'listOf'; readonly column: string; readonly values: readonly string[] }
  /**
   * A list is not empty, has one dimension and is counted from 1 (ADR
   * 0181). Three terms, each for a value the two others let through: `{}`
   * has no dimension at all, a list of lists passes `<@`, and so does a
   * list with another lower bound.
   */
  | { readonly rule: 'listShape'; readonly column: string }
  /**
   * The top of a JSON value is an object or a list, never a scalar and
   * never the JSON `null` (ADR 0174): what every reader of the column may
   * take for granted, also of a row written past the data layer.
   */
  | { readonly rule: 'jsonTop'; readonly column: string }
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
   * The limits of a decimal, either or both, each in its shortest form
   * (`0.5`, never `0.50`; ADR 0165), so that a change of the scale of the
   * column is no change of the rule. The name of the constraint is that of
   * `range`. In SQL a limit is written with the scale of the column, and
   * the comparison of the catalog reads it by value.
   */
  | {
      readonly rule: 'decimalRange';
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

/**
 * For the limits of a decimal, the digits after the point of the column
 * they are on, among the columns of its table: what the SQL of the rule is
 * written with (ADR 0165). Nothing for every other rule, and nothing when
 * the column is not a `numeric`.
 */
export function decimalsOfCheck(
  columns: readonly { readonly name: string; readonly type: ColumnType }[],
  check: CheckRule,
): number | undefined {
  if (check.rule !== 'decimalRange') return undefined;
  const column = columns.find((candidate) => candidate.name === check.column);
  return column === undefined ? undefined : numericOf(column.type)?.scale;
}
