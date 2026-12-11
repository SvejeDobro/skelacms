import type { CollectionDefinition } from './collection-definition.ts';
import type { EnumField, FieldDefinition } from './field-definition.ts';

/**
 * Which state of the content a read sees (plan repository, ADR 0019).
 * A branch perspective is added when branches are.
 */
export type Perspective = 'published' | 'working';

/** The value a field holds in a document that was read in one locale. */
type FieldValue<Field extends FieldDefinition> = Field extends EnumField
  ? Field['options'][number]['value']
  : Field extends { type: 'text' | 'slug' | 'date' }
    ? string
    : never;

/**
 * `null` when the field may be empty in this perspective, `never` otherwise.
 *
 * | Field                | published | working  |
 * | -------------------- | --------- | -------- |
 * | `required: 'always'` | set       | set      |
 * | `required: true`     | set       | may be empty, if the collection has drafts |
 * | not required         | may be empty | may be empty |
 *
 * **A localized field may be empty in both, whatever it requires.** The
 * type describes a read in any locale: `'always'` holds in the default
 * locale only (ADR 0059), a document may be published with a locale
 * unfinished until publishing decides otherwise (pull request 8), and a
 * read returns what its locale holds unless it asks for fallback (ADR
 * 0079). The type does not know the locale or the option, so it says what
 * is true in every case.
 */
type Empty<
  Field extends FieldDefinition,
  Drafts extends boolean,
  P extends Perspective,
> = Field extends { localized: true }
  ? // Required or not: outside the default locale a translation may be missing (ADR 0059, 0079).
    null
  : Field extends { required: 'always' }
    ? never
    : Field extends { required: true }
      ? P extends 'working'
        ? Drafts extends false
          ? never
          : null
        : never
      : null;

/**
 * The type of a document of a collection, inferred from its definition.
 *
 * The type describes a read in one locale: a localized field is a single
 * value, and one that may be empty (see `Empty`).
 *
 * The delivery SDK uses the `published` type. The admin and server code use
 * the `working` type, in which a field that is only required on publish can
 * still be empty.
 */
export type InferDocument<
  Collection extends CollectionDefinition,
  P extends Perspective = 'working',
> =
  Collection extends CollectionDefinition<string, infer Drafts, infer Fields>
    ? Flatten<
        { readonly id: string } & {
          readonly [Name in keyof Fields]:
            FieldValue<Fields[Name]> | Empty<Fields[Name], Drafts, P>;
        }
      >
    : never;

/** Turns an intersection into one object type, so editors show it in full. */
type Flatten<T> = { [Key in keyof T]: T[Key] };
