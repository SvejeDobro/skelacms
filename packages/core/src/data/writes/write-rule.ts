export type WriteRule =
  /** The input is not a plain object. */
  | 'notAnObject'
  /** `__proto__`, `constructor` or `prototype` as a key. */
  | 'forbiddenKey'
  /** A key that is not a field of the collection. System fields are among them. */
  | 'unknownField'
  /** A field that only hooks and the system set. */
  | 'readOnly'
  /** A value of another type than the field's. */
  | 'type'
  /** A string that is not text: a NUL character, or half of a surrogate pair. */
  | 'invalidText'
  /** A text above the limit in bytes. */
  | 'tooLarge'
  | 'required'
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  /** Not one of the options of an enum. */
  | 'option'
  /** A list with more elements than its field takes (plan repository, ADR 0180). */
  | 'maxItems'
  /** An element a list already holds, where its field takes each once (ADR 0181). */
  | 'duplicate'
  /** Not the format of the field: a slug, a date. */
  | 'format'
  | 'min'
  | 'max'
  /** A decimal with more digits after the point than its field keeps. Nothing is rounded. */
  | 'scale'
  /** A decimal with more digits before the point than its field holds. */
  | 'precision'
  /** An amount of money outside the range every amount has (plan repository, ADR 0149). */
  | 'range'
  /** A value of a json field that nests deeper than 10 (ADR 0174). */
  | 'depth'
  /** A number in a value of a json field that is not finite, or a whole number outside the safe range (ADR 0174). */
  | 'number'
  /** A member that a value which is an object does not have (ADR 0170). */
  | 'unknownMember'
  /** The locale of the write is not a locale of the project. */
  | 'locale'
  /** An update did not say which version it was based on, or what it said is no version. */
  | 'version'
  /** A value that the system generates could not be generated from what was sent. */
  | 'generated';

/** What a check of one value found wrong: the rule it broke, and a message that never repeats the value. */
export interface Found {
  readonly rule: WriteRule;
  readonly message: string;
  /**
   * Where in the value, for a value that has members: the steps from the
   * field to the place (plan repository, ADR 0170). **Each is a name the
   * type has or a position, never a key a client wrote.** Absent for a
   * problem of the value as a whole.
   */
  readonly at?: readonly (string | number)[];
}
