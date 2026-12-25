/**
 * The kinds of value a field holds (plan repository, ADR 0154). A kind is
 * how a value travels in JSON and what the driver is given. It is not the
 * type of a field: text, a slug, an option of an enum and a date are all
 * of the kind `text`.
 *
 * **Nothing is converted between kinds, anywhere:** the string "5" is no
 * number in the body of a write, in a filter or in a cursor, and the number
 * 5 is no text. The generic code of the data layer checks the kind of a
 * value before anything else looks at it; the part of a field type is only
 * ever handed a value of its kind.
 *
 * A closed list. A kind is added with the first field type that needs it.
 */
export interface ValueByKind {
  readonly text: string;
  readonly number: number;
  readonly boolean: boolean;
  /**
   * A JSON object (ADR 0170): not null, not a list, not a text that holds
   * JSON. What its members are, the part of the type says. **A value of
   * this kind is never compared whole and never bound:** a column holds a
   * member of it (ADR 0171), and a filter, a sort and a cursor go by a
   * member.
   */
  readonly object: ObjectValue;
  /**
   * A JSON object or a JSON list, with anything of JSON inside (ADR 0174):
   * the value of the type `json` and of nothing else. Nobody names its
   * members. **It is held whole in one column and never compared:** a
   * filter asks only whether there is one, and no sort, cursor or index
   * goes by it. The statement is given its JSON text, never the value.
   */
  readonly json: JsonValue;
  /**
   * A JSON list whose elements are all of one kind (ADR 0180): not null,
   * not a text that holds a list. The part of the type says the kind of
   * the elements and how many there may be, and generic code checks both
   * before the part sees the value. **An empty list is no value.** A list
   * is bound and read whole, and never compared whole: a filter asks about
   * its elements.
   */
  readonly list: ListValue;
}

/** A value that is an object: its members by name. */
export type ObjectValue = Readonly<Record<string, unknown>>;

/** A value that is JSON: an object or a list. */
export type JsonValue = Readonly<Record<string, unknown>> | readonly unknown[];

/**
 * A value that is a list: its elements, each a value a column could hold
 * by itself. The type `array` widens this by objects when it arrives.
 */
export type ListValue = readonly ScalarValue[];

/**
 * The most elements a list of any type holds (ADR 0180): a position in a
 * problem stays within what a client reads (0 to 9999, ADR 0170).
 */
export const MAX_LIST_ITEMS = 10_000;

export type ValueKind = keyof ValueByKind;

/**
 * The kinds a statement binds as they are, a filter compares and a cursor
 * carries: every kind but an object, whose members are those, JSON,
 * which a column holds as its text, and a list, whose elements are those.
 */
export type ScalarKind = Exclude<ValueKind, 'object' | 'json' | 'list'>;

/** A value of a field, of any kind. */
export type FieldValue = ValueByKind[ValueKind];

/** A value of one column, and of one member of an object. */
export type ScalarValue = ValueByKind[ScalarKind];

/** Whether a value is a plain object: one that JSON made, or a literal of the program. */
function isPlain(value: unknown): value is ObjectValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const IS_OF: { readonly [Kind in ValueKind]: (value: unknown) => value is ValueByKind[Kind] } = {
  text: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number',
  boolean: (value) => typeof value === 'boolean',
  // A plain object: one that JSON made, or a literal of the program. Not a
  // list, not a date, not an instance of a class.
  object: isPlain,
  // The top alone: what is inside it, the part of the type walks.
  json: (value): value is JsonValue => Array.isArray(value) || isPlain(value),
  // The top alone: the elements are checked one by one, by generic code,
  // against the kind the part of the type names.
  list: (value): value is ListValue => Array.isArray(value),
};

/** How a message names a value of each kind. */
export const KIND_IN_WORDS: Readonly<Record<ValueKind, string>> = {
  text: 'a string',
  number: 'a number',
  boolean: 'true or false',
  object: 'an object',
  json: 'a JSON object or a JSON list',
  list: 'a list',
};

/**
 * Whether a value is one a column holds, of whichever kind. For the one
 * place that carries the value of a column without knowing its field; a
 * kind that is added is known here without a change.
 */
export function isScalarValue(value: unknown): value is ScalarValue {
  return IS_OF.text(value) || IS_OF.number(value) || IS_OF.boolean(value);
}

/** Whether a value is of a kind, as it stands. */
export function hasKind<Kind extends ValueKind>(
  kind: Kind,
  value: unknown,
): value is ValueByKind[Kind] {
  return IS_OF[kind](value);
}
