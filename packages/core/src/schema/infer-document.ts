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
 */
type Empty<
  Field extends FieldDefinition,
  Drafts extends boolean,
  P extends Perspective,
> = Field extends { required: 'always' }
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
 * The type describes a read in one locale: a localized field is a single value.
 *
 * Open point: for a localized field with `required: true`, the `published`
 * type says the value is set. That holds only if publishing requires every
 * published locale, or if fallback always fills the gap. It depends on the
 * decision about missing translations and must be revisited when that is
 * made, at the latest with the read side of the data layer.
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
