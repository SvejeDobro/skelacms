import type { FieldDefinitionByType, FieldType } from '../../schema/field-definition.ts';
import type {
  CheckRule,
  ColumnCarry,
  ColumnCollation,
  ColumnSuffix,
  ColumnType,
} from '../migrations/storage-column.ts';
import type { EveryFieldDescription, FieldDescriptionByType } from '../reads/field-description.ts';
import type { ListType, PartType, ReadableField } from '../reads/readable-field.ts';
import type { ReadPart } from '../reads/read-part.ts';
import type { ScalarValue, ValueByKind } from '../value-kind.ts';
import type { Clock } from '../writes/clock.ts';
import type { Found } from '../writes/write-rule.ts';

/**
 * The kind of value each field type holds (plan repository, ADR 0154). A
 * type that is missing here has no part: `DataPart` does not compile.
 */
export interface ValueKindByType {
  readonly text: 'text';
  readonly slug: 'text';
  readonly enum: 'text';
  readonly date: 'text';
  readonly datetime: 'text';
  readonly integer: 'number';
  readonly decimal: 'text';
  readonly boolean: 'boolean';
  readonly money: 'object';
  readonly json: 'json';
}

/**
 * One member of a value that is held in several columns (plan repository,
 * ADR 0156, 0171). The first member is in the column of the field, whose
 * type and collation the part says as for every type; a further one is in
 * a column named by a suffix of the closed list.
 */
export type ValueMember = {
  /** The name of the member in the value, and of the part in a filter. */
  readonly name: string;
  /** How a query reads, filters and binds it. */
  readonly type: PartType;
} & (
  | { readonly suffix: null }
  | {
      readonly suffix: ColumnSuffix;
      readonly columnType: ColumnType;
      readonly collation: ColumnCollation | null;
    }
);

/** How a value is held in several columns: its members, and the value as their values. */
export interface ValueMembers<Value> {
  /** In the order of the columns. Exactly one has no suffix. */
  readonly list: readonly ValueMember[];
  /** The value of each member, by its name. The value passed `checkWrite`. */
  readonly split: (value: Value) => Readonly<Record<string, ScalarValue>>;
}

/** A value of a field of one type, or one element of it when the field holds a list. */
export type ValueOfType<Type extends FieldType> = ValueByKind[ValueKindByType[Type]];

/**
 * What a field holds when its value is a list (plan repository, ADR 0180):
 * a list of values of the kind of its type, each checked by generic code
 * before the part sees them.
 */
export interface ListOf<Element> {
  /** How a query reads the field: a type of its own, with the operators of a list (ADR 0182). */
  readonly readAs: ListType;
  /** The most elements a value has. Generic code refuses a longer one before it reads an element. */
  readonly most: number;
  /**
   * Checks the elements against the rules of the field, after the checks
   * generic code makes: the list is not empty and not too long, and every
   * element is of the kind. A problem of an element says its position in
   * `at`; an element has at most one.
   */
  readonly checkWrite: (name: string, elements: readonly Element[]) => readonly Found[];
}

/** What an index of `index: true` is, for a field: one that serves an order, or one that serves the elements of a list. */
export type IndexMethod = 'btree' | 'gin';

/**
 * What the data layer knows of one field type (plan repository, ADR 0146):
 * how it is stored, what a write of it must keep, and how it is read. Each
 * type has one, in a file of its own beside this one, and `DATA_PARTS`
 * holds them all.
 */
export interface DataPart<Type extends FieldType> {
  /**
   * The kind of its value (ADR 0154), or of each element when the field
   * holds a list. Generic code checks it before this part is handed
   * anything, at every door a value comes in by.
   */
  readonly kind: ValueKindByType[Type];
  /**
   * For a field written so that its value is a list of values of the kind
   * (ADR 0180, 0181): what the list is. Undefined for a field whose value
   * is one. Everything that asks whether a field holds a list asks here.
   */
  readonly listOf: (field: FieldDefinitionByType[Type]) => ListOf<ValueOfType<Type>> | undefined;
  /** The type of the column of a field: for most types one type, for some a type with what the field says (ADR 0150). */
  readonly columnType: (field: FieldDefinitionByType[Type]) => ColumnType;
  /** The collation its column is declared with, or null for that of the database (ADR 0077). */
  readonly collation: ColumnCollation | null;
  /**
   * The CHECK constraints of its columns, in the order they are named.
   * `column` is the first column of the field; a type with further
   * columns names them from it (`furtherColumnName`).
   */
  readonly checks: (field: FieldDefinitionByType[Type], column: string) => readonly CheckRule[];
  /**
   * The members of a value that is held in several columns, or undefined
   * for a type whose value is in one (ADR 0171). The storage model, a
   * write, a read and a publish all take the columns of a field from here.
   */
  readonly members: ValueMembers<ValueOfType<Type>> | undefined;
  /**
   * Whether a column of the first type can become one of the second with
   * no row refusing and no stored value changing (ADR 0164). Asked with
   * every pair of column types that a migration would change, also with
   * types that are not this part's: it says yes only for two of its own
   * form. A type whose column type has no parameter says no to all.
   */
  readonly isSafeTypeChange: (from: ColumnType, to: ColumnType) => boolean;
  /**
   * How every value of a column of the first type is carried into one of
   * the second, where the value changes its shape and none is lost and no
   * row can refuse it (ADR 0183), or undefined: the change is then not
   * this part's to make. The answer is a name of a closed list of
   * expressions, never SQL, and depends on the two types alone.
   */
  readonly carriesOver: (from: ColumnType, to: ColumnType) => ColumnCarry | undefined;
  /**
   * What `index: true` builds for a field written like this, when it is
   * not localized (ADR 0100, 0182), or undefined when it is not built in
   * this slice. Only a B-tree takes part in an index of a collection.
   */
  readonly indexMethod: (field: FieldDefinitionByType[Type]) => IndexMethod | undefined;
  /** What of a definition PostgreSQL cannot store, if anything: the option at fault and why. */
  readonly notStorable: (
    field: FieldDefinitionByType[Type],
  ) => { readonly option: string; readonly message: string } | undefined;
  /** Whether a write of the empty string is a write of no value (ADR 0097). */
  readonly emptyStringIsNoValue: boolean;
  /**
   * Checks a value against the rules of the field: what comes after the
   * checks generic code makes (the kind, and for text its size and that it
   * is text), in the fixed order of a write (ADR 0061, 0154).
   */
  readonly checkWrite: (
    name: string,
    field: FieldDefinitionByType[Type],
    value: ValueOfType<Type>,
  ) => Found | undefined;
  /**
   * The value of a field of this type that has `defaultFrom: 'now'` and
   * was not sent, from the clock of the write (ADR 0162). Undefined for a
   * type that has no such default.
   */
  readonly now: ((clock: Clock) => ValueOfType<Type>) | undefined;
  /**
   * What the admin is told of a field of this type: what it is told of
   * every field, given here, and what only this type says.
   */
  readonly describe: (
    field: FieldDefinitionByType[Type],
    every: EveryFieldDescription,
  ) => FieldDescriptionByType[Type];
  /** What a query must know of the field to check a value against it. */
  readonly readable: (
    field: FieldDefinitionByType[Type],
  ) => Pick<ReadableField, 'options' | 'maxLength' | 'numeric' | 'maxItems'>;
  /** How a query filters by it, sorts by it and selects it. */
  readonly read: ReadPart<ValueKindByType[Type]>;
}
