import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import type { FieldType, SlugField } from './field-definition.ts';

/**
 * The rules a value of a field must keep, derived from its definition
 * (plan repository, ADR 0068).
 *
 * This list is the one source. The check of the data layer and both JSON
 * Schemas of a document are derived from it, never from the definition
 * directly, so a rule cannot reach one of them and miss the others.
 */

/** The upper limit of one text value, in UTF-8 bytes (ADR 0061). A definition can lower it, never raise it. */
export const MAX_TEXT_BYTES = 1_048_576;

/**
 * The longest value a field with a `pattern` may accept, in code points
 * (ADR 0061).
 *
 * Node has no regular expression engine that runs in linear time, so a
 * pattern with catastrophic backtracking is stopped by the size of its
 * input and by nothing else.
 */
export const MAX_LENGTH_WITH_PATTERN = 1000;

/**
 * The longest slug, in characters (plan repository, ADR 0071). A `slug`
 * field that names no `maxLength` has this one, and may name a lower one.
 * A slug is indexed, and an index entry has a size limit.
 */
export const MAX_SLUG_LENGTH = 200;

/**
 * A list is sorted by a text only when the text is at most this long, in
 * code points (plan repository, ADR 0081): a `text` field with a
 * `maxLength` up to this, a slug, an enum. The value of a sort key goes
 * into the cursor of a list, and the limits of a cursor are derived from
 * this number (ADR 0082), so there is one source for them.
 */
export const MAX_SORTABLE_TEXT_LENGTH = 200;

/**
 * The longest value of an enum, in code points. The config validator
 * refuses a longer one, so every enum can be sorted by (ADR 0081).
 */
export const MAX_ENUM_VALUE_LENGTH = MAX_SORTABLE_TEXT_LENGTH;

/** The most options an enum with `multiple` has (plan repository, ADR 0181): also the most elements of a value. */
export const MAX_OPTIONS_OF_A_LIST = 1000;

/**
 * The limit of a slug field: its own, or the one every slug has.
 *
 * @throws CmsError `CONFIG_INVALID_LIMIT` when the definition names a limit that no slug can have.
 *   The config validator refuses such a definition, so this is a definition that did not pass it.
 */
export function slugLimit(field: SlugField): number {
  const limit = field.maxLength ?? MAX_SLUG_LENGTH;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SLUG_LENGTH) {
    throw new CmsError(
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `The maxLength of a slug is a whole number from 1 to ${MAX_SLUG_LENGTH}. This definition did not pass the config validator.`,
    );
  }
  return limit;
}

/**
 * The flags every pattern of a definition is compiled with: the config
 * validator and the check of a write use them, and they are the flags Ajv
 * uses for `pattern`, so that the published schema means the same.
 */
export const PATTERN_FLAGS = 'u';

/**
 * The format of a slug (ADR 0053). Linear: no nested quantifier.
 *
 * An empty string is not a slug. A slug is generated before the check of a
 * write runs (ADR 0064), so the check never has to let an empty one through.
 */
export const SLUG_PATTERN = '^[a-z0-9]+(?:-[a-z0-9]+)*$';

/** A date as it is written. That the day exists is a rule no pattern states. */
export const DATE_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';

/**
 * The range of an `integer` field: 32 bits with a sign (plan repository,
 * ADR 0148). It is the range of the column, of GraphQL `Int` and of what a
 * write takes, so that one value means the same in all three.
 */
export const MIN_INTEGER = -2_147_483_648;
export const MAX_INTEGER = 2_147_483_647;

/**
 * Whether a value is a whole number an `integer` field can hold. Nothing
 * is converted: a string is not one. 5.0 is: after JSON is parsed it is
 * the number 5 (ADR 0154).
 */
export function isInteger32(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_INTEGER &&
    value <= MAX_INTEGER
  );
}

/**
 * The upper limit of a value of a json field, in UTF-8 bytes of its JSON
 * text without spaces (plan repository, ADR 0151, 0174). A definition can
 * lower it with `maxBytes`, never raise it.
 */
export const MAX_JSON_BYTES = 65_536;

/** How deep a value of a json field nests at most: the object or list at the top is 1 (ADR 0174). */
export const MAX_JSON_VALUE_DEPTH = 10;

/** The rules of a value, for each field type. */
export interface FieldRulesByType {
  readonly text: {
    readonly type: 'text';
    readonly minLength?: number;
    readonly maxLength?: number;
    /** Only ever beside a `maxLength` of at most `MAX_LENGTH_WITH_PATTERN`. */
    readonly pattern?: string;
  };
  readonly slug: { readonly type: 'slug'; readonly maxLength: number };
  readonly enum: {
    readonly type: 'enum';
    readonly options: readonly string[];
    /** Whether a value is a list of options (ADR 0181). */
    readonly multiple: boolean;
  };
  readonly date: { readonly type: 'date'; readonly min?: string; readonly max?: string };
  readonly datetime: { readonly type: 'datetime'; readonly min?: string; readonly max?: string };
  readonly integer: { readonly type: 'integer'; readonly min: number; readonly max: number };
  readonly decimal: {
    readonly type: 'decimal';
    readonly precision: number;
    readonly scale: number;
    readonly min?: string;
    readonly max?: string;
  };
  readonly boolean: { readonly type: 'boolean' };
  readonly money: {
    readonly type: 'money';
    readonly currencies: readonly string[];
    readonly min?: string;
    readonly max?: string;
  };
  readonly json: { readonly type: 'json'; readonly maxBytes: number };
}

export type FieldRules = FieldRulesByType[FieldType];
