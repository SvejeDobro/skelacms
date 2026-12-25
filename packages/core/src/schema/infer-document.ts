import type { CollectionDefinition } from './collection-definition.ts';
import type {
  EnumField,
  FieldDefinition,
  FieldType,
  JsonValue,
  MoneyField,
} from './field-definition.ts';

/**
 * Which state of the content a read sees (plan repository, ADR 0019).
 * A branch perspective is added when branches are.
 */
export type Perspective = 'published' | 'working';

/** The value a field holds in a document that was read in one locale. */
type FieldValue<Field extends FieldDefinition> = FieldValueByType<Field>[Field['type']];

/**
 * The value of a field of each type (plan repository, ADR 0146). The part
 * of a type that is a type and no value: `EveryFieldType` refuses a map
 * that lacks one.
 */
type FieldValueByType<Field extends FieldDefinition> = EveryFieldType<{
  text: string;
  slug: string;
  /** One of the values of its options, as the definition writes them; with `multiple`, a list of them. */
  enum: Field extends EnumField
    ? Field extends { readonly multiple: true }
      ? readonly Field['options'][number]['value'][]
      : Field['options'][number]['value']
    : never;
  /** `YYYY-MM-DD`. */
  date: string;
  /** An instant in UTC with milliseconds, as `2026-12-14T21:30:00.000Z`. */
  datetime: string;
  /** A whole number of 32 bits. */
  integer: number;
  /** A decimal as a string, with the decimals of its field: `"2.50"`. */
  decimal: string;
  boolean: boolean;
  /** The amount in the smallest unit, as a string, and one of the currencies of the field. */
  money: {
    readonly amount: string;
    readonly currency: Field extends MoneyField ? Field['currencies'][number] : never;
  };
  /** A JSON object or list. Nothing says what is in it. */
  json: JsonValue;
}>;

/** A map that has a member for every field type. */
type EveryFieldType<Map extends Readonly<Record<FieldType, unknown>>> = Map;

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
 * locale only on a save (ADR 0059), a locale that holds no value is not
 * published at all (ADR 0083), and a read returns what its locale holds
 * unless it asks for fallback (ADR 0079). The type does not know the locale or the option, so it says what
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
          // A private field is in no published document (ADR 0033).
          readonly [
            Name in keyof Fields as P extends 'published'
              ? Fields[Name] extends { private: true }
                ? never
                : Name
              : Name
          ]: FieldValue<Fields[Name]> | Empty<Fields[Name], Drafts, P>;
        }
      >
    : never;

/** Turns an intersection into one object type, so editors show it in full. */
type Flatten<T> = { [Key in keyof T]: T[Key] };
