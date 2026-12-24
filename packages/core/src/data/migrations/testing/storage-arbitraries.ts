import fc from 'fast-check';

import { COLLECTION_NAMES, FIELD_NAMES, OPTION_VALUES, withUniqueIds } from './storage-specs.ts';

// Generated specifications of definitions, for the property tests of the
// storage hash and for the test that reads every generated model back from
// a real database. One set of generators, so that both test the same space.

const fieldSpec = fc.record({
  id: fc.integer({ min: 0, max: 40 }),
  name: fc.constantFrom(...FIELD_NAMES),
  type: fc.constantFrom(
    'text' as const,
    'slug' as const,
    'enum' as const,
    'date' as const,
    'datetime' as const,
    'integer' as const,
    'decimal' as const,
    'boolean' as const,
    'money' as const,
    'json' as const,
  ),
  isLocalized: fc.boolean(),
  isPrivate: fc.boolean(),
  unique: fc.constantFrom('no' as const, 'yes' as const, 'locale' as const),
  isIndexed: fc.boolean(),
  maxLength: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
  options: fc.uniqueArray(fc.constantFrom(...OPTION_VALUES), { minLength: 1, maxLength: 4 }),
  // The limits of a number: none, one or both, below zero, zero and above, and the ends of 32 bits.
  limits: fc.uniqueArray(fc.constantFrom(-2_147_483_648, -7, -1, 0, 1, 12, 2_147_483_647), {
    maxLength: 2,
  }),
  hasUpperLimitOnly: fc.boolean(),
});

/** Up to three collections with up to five fields each, with unique names and ids. */
export const collectionSpecs = fc
  .uniqueArray(
    fc.record({
      id: fc.integer({ min: 0, max: 3 }),
      name: fc.constantFrom(...COLLECTION_NAMES),
      fields: fc.uniqueArray(fieldSpec, { maxLength: 5, selector: (field) => field.name }),
    }),
    { maxLength: 3, selector: (collection) => collection.name },
  )
  .map(withUniqueIds);

/** What a definition may say without the database hearing of it. */
export const noise = fc.record({
  hasLabels: fc.boolean(),
  required: fc.constantFrom(false, true, 'always' as const),
  isMultiline: fc.boolean(),
  isReversed: fc.boolean(),
});
