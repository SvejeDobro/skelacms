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
}

export type ValueKind = keyof ValueByKind;

/** A value of a field, of any kind. */
export type FieldValue = ValueByKind[ValueKind];

const TYPE_OF: Readonly<Record<ValueKind, string>> = {
  text: 'string',
  number: 'number',
  boolean: 'boolean',
};

/** How a message names a value of each kind. */
export const KIND_IN_WORDS: Readonly<Record<ValueKind, string>> = {
  text: 'a string',
  number: 'a number',
  boolean: 'true or false',
};

/**
 * Whether a value is of one of the kinds, whichever. For the one place
 * that carries a value without knowing its field; a kind that is added is
 * known here without a change.
 */
export function isFieldValue(value: unknown): value is FieldValue {
  return Object.values(TYPE_OF).includes(typeof value);
}

/** Whether a value is of a kind, as it stands. */
export function hasKind<Kind extends ValueKind>(
  kind: Kind,
  value: unknown,
): value is ValueByKind[Kind] {
  return typeof value === TYPE_OF[kind];
}
