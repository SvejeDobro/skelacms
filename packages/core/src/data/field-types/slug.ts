import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { SlugField } from '../../schema/field-definition.ts';
import { MAX_SORTABLE_TEXT_LENGTH, SLUG_PATTERN, slugLimit } from '../../schema/field-rules.ts';
import { slugSchema } from '../../schema/field-types/slug.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';
import { lengthOf, tooLong } from './text-length.ts';

const SLUG_FORMAT = new RegExp(SLUG_PATTERN);

export const slugData: DataPart<'slug'> = {
  kind: 'text',
  columnType: () => 'text',
  // Compared byte by byte (ADR 0077).
  collation: 'C',
  checks: (field, column) => [
    // Every slug has a limit (ADR 0071).
    { rule: 'maxLength', column, max: slugLimit(field) },
    { rule: 'slugFormat', column },
  ],
  isSafeTypeChange: () => false,
  carriesOver: () => undefined,
  listOf: () => undefined,
  members: undefined,
  indexMethod: () => 'btree',
  notStorable: () => undefined,
  // An empty slug is one to generate, or one nothing will fill in: never "no value" by itself.
  emptyStringIsNoValue: false,
  checkWrite: (name, field, value) => {
    const long = tooLong(name, lengthOf(value), slugSchema.rules(field).maxLength);
    if (long !== undefined) return long;
    // A slug that was sent is checked and never adjusted (ADR 0064).
    // An empty string is refused as well: the generator runs before
    // this check, so an empty slug here is one nothing will fill in.
    // The pattern is ours and linear.
    return SLUG_FORMAT.test(value)
      ? undefined
      : {
          rule: 'format',
          message: `"${name}" is a slug: lowercase letters a to z and digits, in groups joined by single hyphens.`,
        };
  },
  now: undefined,
  describe: (field, every) =>
    describedAs('slug', every, { maxLength: slugLimit(field), from: field.from }),
  readable: (field) => ({ maxLength: slugLimit(field) }),
  read: {
    kind: 'text',
    operators: ['eq', 'ne', 'in', 'startsWith', 'null'],
    checkValue: (_field, input) => ({ ok: true, value: input }),
    isSortable: (field) =>
      field.maxLength !== undefined && field.maxLength <= MAX_SORTABLE_TEXT_LENGTH,
    emptyStringIsNoValue: true,
    // By code point, which is the collation its column is declared with: no
    // collation is named, or the index would not serve the order (ADR 0100, 0112).
    ordersByLocale: false,
    comparedAs: 'bound',
    selectedAs: 'stored',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};

/** The slug fields of a collection, by name: what the hook that generates slugs works on. */
export function slugFieldsOf(
  collection: CollectionDefinition,
): readonly (readonly [name: string, field: SlugField])[] {
  return Object.entries(collection.fields).flatMap(([name, field]) =>
    field.type === 'slug' ? [[name, field] as const] : [],
  );
}
