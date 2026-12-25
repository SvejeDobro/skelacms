import type { FieldType, LocalizedText, Required } from '../../schema/field-definition.ts';

export interface OptionDescription {
  readonly value: string;
  readonly label?: LocalizedText;
}

/** What the admin is told of every field, whatever its type. */
export interface EveryFieldDescription {
  readonly name: string;
  readonly label?: LocalizedText;
  readonly required: Required;
  readonly localized: boolean;
  /** Never shown by the delivery API. The admin marks it. */
  readonly private: boolean;
  /**
   * Whether the server fills an empty field of a new document from the
   * definition. Never the default itself (plan repository, ADR 0153).
   */
  readonly hasDefault: boolean;
  /** Whether a list of the working state can be filtered by it. */
  readonly filterable: boolean;
  /** Whether a list of the working state can be sorted by it. */
  readonly sortable: boolean;
}

export interface TextDescription extends EveryFieldDescription {
  readonly type: 'text';
  readonly multiline?: boolean;
  /** In code points. */
  readonly maxLength?: number;
}

export interface SlugDescription extends EveryFieldDescription {
  readonly type: 'slug';
  /** In code points. Every slug has one. */
  readonly maxLength: number;
  /** The field it is generated from when it is left empty. */
  readonly from: string;
}

export interface EnumDescription extends EveryFieldDescription {
  readonly type: 'enum';
  /** In the order of the definition. */
  readonly options: readonly OptionDescription[];
  /** Never said of an enum whose value is one option. */
  readonly multiple?: never;
}

/** An enum whose value is a list of its options (plan repository, ADR 0181). */
export interface EnumListDescription extends EveryFieldDescription {
  readonly type: 'enum';
  /** In the order of the definition. */
  readonly options: readonly OptionDescription[];
  readonly multiple: true;
}

export interface DateDescription extends EveryFieldDescription {
  readonly type: 'date';
}

export interface DatetimeDescription extends EveryFieldDescription {
  readonly type: 'datetime';
}

export interface IntegerDescription extends EveryFieldDescription {
  readonly type: 'integer';
  /** The limits of the field, when its definition names them. */
  readonly min?: number;
  readonly max?: number;
}

export interface DecimalDescription extends EveryFieldDescription {
  readonly type: 'decimal';
  /** How many digits a value has at most, and how many of them after the point (plan repository, ADR 0166). */
  readonly precision: number;
  readonly scale: number;
  /** The limits of the field, when its definition names them: decimals as the API writes them, with the decimals of the field. */
  readonly min?: string;
  readonly max?: string;
}

export interface BooleanDescription extends EveryFieldDescription {
  readonly type: 'boolean';
}

/** A currency a money field takes, as a client is told of it (plan repository, ADR 0169). */
export interface CurrencyDescription {
  /** The code of ISO 4217. */
  readonly code: string;
  /** How many decimals of the main unit the smallest unit is: 2 for EUR, 0 for JPY. It never changes for a code. */
  readonly decimals: number;
}

export interface MoneyDescription extends EveryFieldDescription {
  readonly type: 'money';
  /** The currencies a value may be in, in the order of the definition. */
  readonly currencies: readonly CurrencyDescription[];
  /** The limits of the amount, in the smallest unit, as text (ADR 0149). */
  readonly min?: string;
  readonly max?: string;
}

export interface JsonDescription extends EveryFieldDescription {
  readonly type: 'json';
}

/**
 * The description of a field, by its type: what belongs to a type is
 * required there and exists nowhere else, so the compiler ties a member to
 * its type. A type that is added to the list of field types does not
 * compile until it has a description here.
 */
export interface FieldDescriptionByType {
  text: TextDescription;
  slug: SlugDescription;
  enum: EnumDescription | EnumListDescription;
  date: DateDescription;
  datetime: DatetimeDescription;
  integer: IntegerDescription;
  decimal: DecimalDescription;
  boolean: BooleanDescription;
  money: MoneyDescription;
  json: JsonDescription;
}

export type FieldDescription = FieldDescriptionByType[FieldType];
