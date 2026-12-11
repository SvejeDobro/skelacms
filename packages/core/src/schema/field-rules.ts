import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import type { CollectionDefinition } from './collection-definition.ts';
import type { FieldDefinition, SlugField } from './field-definition.ts';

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

export type FieldRules =
  | {
      readonly kind: 'text';
      readonly minLength?: number;
      readonly maxLength?: number;
      /** Only ever beside a `maxLength` of at most `MAX_LENGTH_WITH_PATTERN`. */
      readonly pattern?: string;
    }
  | { readonly kind: 'slug'; readonly maxLength: number }
  | { readonly kind: 'enum'; readonly options: readonly string[] }
  | { readonly kind: 'date'; readonly min?: string; readonly max?: string };

/** A field as a write sees it. */
export interface WritableField {
  readonly name: string;
  readonly localized: boolean;
  readonly rules: FieldRules;
}

export function fieldRules(field: FieldDefinition): FieldRules {
  switch (field.type) {
    case 'text': {
      const { minLength, maxLength, pattern } = field;
      // A pattern without a bound on its input must not run, and must not
      // be dropped either: without it the field would accept what its
      // definition forbids. The config validator refuses such a definition,
      // so reaching this is a fault of the program, not of any input.
      if (
        pattern !== undefined &&
        (maxLength === undefined || maxLength > MAX_LENGTH_WITH_PATTERN)
      ) {
        throw new CmsError(
          ERROR_CODES.CONFIG_PATTERN_WITHOUT_MAX_LENGTH,
          `A field with a pattern needs a maxLength of at most ${MAX_LENGTH_WITH_PATTERN}. ` +
            'This definition did not pass the config validator, which refuses it.',
        );
      }
      return {
        kind: 'text',
        ...(minLength === undefined ? {} : { minLength }),
        ...(maxLength === undefined ? {} : { maxLength }),
        ...(pattern === undefined ? {} : { pattern }),
      };
    }
    case 'slug':
      return { kind: 'slug', maxLength: slugLimit(field) };
    case 'enum':
      return { kind: 'enum', options: field.options.map((option) => option.value) };
    case 'date':
      return {
        kind: 'date',
        ...(field.min === undefined ? {} : { min: field.min }),
        ...(field.max === undefined ? {} : { max: field.max }),
      };
  }
}

/** The fields of a collection that a write may name. A read-only field is not among them. */
export function writableFields(collection: CollectionDefinition): readonly WritableField[] {
  return Object.entries(collection.fields)
    .filter(([, field]) => field.readOnly !== true)
    .map(([name, field]) => ({
      name,
      localized: field.localized === true,
      rules: fieldRules(field),
    }));
}
