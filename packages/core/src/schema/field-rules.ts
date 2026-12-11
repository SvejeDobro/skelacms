import type { CollectionDefinition } from './collection-definition.ts';
import type { FieldDefinition } from './field-definition.ts';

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
 * The format of a slug (ADR 0053), or nothing at all: an empty slug asks
 * for a generated one (ADR 0064). Linear: no nested quantifier.
 */
export const SLUG_PATTERN = '^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$';

/** A date as it is written. That the day exists is a rule no pattern states. */
export const DATE_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';

export type FieldRules =
  | {
      readonly kind: 'text';
      readonly minLength?: number;
      readonly maxLength?: number;
      /** Present only where it may run: on a field with a small enough `maxLength`. */
      readonly pattern?: string;
    }
  | { readonly kind: 'slug'; readonly maxLength?: number }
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
      // A pattern without a bound on its input is never handed on. The
      // config validator refuses such a definition; this holds also for a
      // definition that reached here without passing it.
      const mayRun =
        pattern !== undefined && maxLength !== undefined && maxLength <= MAX_LENGTH_WITH_PATTERN;
      return {
        kind: 'text',
        ...(minLength === undefined ? {} : { minLength }),
        ...(maxLength === undefined ? {} : { maxLength }),
        ...(mayRun ? { pattern } : {}),
      };
    }
    case 'slug':
      return {
        kind: 'slug',
        ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
      };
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
