import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { diffStorageModels } from './diff-storage.ts';
import { hashStorageModel } from './storage-hash.ts';

// The storage hash is the version of a database (plan repository, ADR 0052).
// The danger is a field of a definition that changes the SQL and is not in
// the hash: such a change would pass without a migration. Examples cannot
// show that nothing is forgotten, so these tests generate definitions.

import {
  COLLECTION_NAMES,
  type CollectionSpec,
  createSql,
  everyId,
  FIELD_NAMES,
  type FieldSpec,
  identity,
  modelOf,
  OPTION_VALUES,
  QUIET,
  withUniqueIds,
} from './storage-specs.ts';

// --- Generators ---
// The same three are in compare-catalog.integration.test.ts. They cannot be
// shared: only a test file may import fast-check, and no test file may be
// imported.

const fieldSpec = fc.record({
  id: fc.integer({ min: 0, max: 40 }),
  name: fc.constantFrom(...FIELD_NAMES),
  type: fc.constantFrom('text' as const, 'slug' as const, 'enum' as const, 'date' as const),
  isLocalized: fc.boolean(),
  isPrivate: fc.boolean(),
  unique: fc.constantFrom('no' as const, 'yes' as const, 'locale' as const),
  maxLength: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
  options: fc.uniqueArray(fc.constantFrom(...OPTION_VALUES), { minLength: 1, maxLength: 4 }),
});

const collectionSpecs = fc
  .uniqueArray(
    fc.record({
      id: fc.integer({ min: 0, max: 3 }),
      name: fc.constantFrom(...COLLECTION_NAMES),
      fields: fc.uniqueArray(fieldSpec, { maxLength: 5, selector: (field) => field.name }),
    }),
    { maxLength: 3, selector: (collection) => collection.name },
  )
  .map(withUniqueIds);

const noise = fc.record({
  hasLabels: fc.boolean(),
  required: fc.constantFrom(false, true, 'always' as const),
  isMultiline: fc.boolean(),
  isReversed: fc.boolean(),
});

/** One small change to one field or one collection, chosen by numbers. */
const mutation = fc.record({
  kind: fc.constantFrom(
    'rename',
    'newId',
    'type',
    'localized',
    'private',
    'unique',
    'maxLength',
    'options',
    'removeField',
    'renameCollection',
    'nothing',
  ),
  collection: fc.nat(),
  field: fc.nat(),
  value: fc.nat(),
});

type Mutation = typeof mutation extends fc.Arbitrary<infer Value> ? Value : never;

function mutate(specs: readonly CollectionSpec[], change: Mutation): CollectionSpec[] {
  const copy = specs.map((spec) => ({ ...spec, fields: [...spec.fields] }));
  const target = copy[change.collection % Math.max(copy.length, 1)];
  if (target === undefined) return copy;

  if (change.kind === 'renameCollection') {
    const name = COLLECTION_NAMES[change.value % COLLECTION_NAMES.length] ?? target.name;
    if (!copy.some((spec) => spec.name === name)) {
      copy[copy.indexOf(target)] = { ...target, name };
    }
    return copy;
  }

  const index = change.field % Math.max(target.fields.length, 1);
  const field = target.fields[index];
  if (field === undefined) return copy;
  const set = (next: Partial<FieldSpec>): void => {
    target.fields[index] = { ...field, ...next };
  };

  switch (change.kind) {
    case 'rename': {
      const name = FIELD_NAMES[change.value % FIELD_NAMES.length] ?? field.name;
      if (!target.fields.some((other) => other.name === name)) set({ name });
      break;
    }
    case 'newId': {
      const id = target.id * 100 + 50 + (change.value % 40);
      if (!target.fields.some((other) => other.id === id)) set({ id });
      break;
    }
    case 'type':
      set({ type: (['text', 'slug', 'enum', 'date'] as const)[change.value % 4] ?? 'text' });
      break;
    case 'localized':
      set({ isLocalized: !field.isLocalized });
      break;
    case 'private':
      set({ isPrivate: !field.isPrivate });
      break;
    case 'unique':
      set({ unique: (['no', 'yes', 'locale'] as const)[change.value % 3] ?? 'no' });
      break;
    case 'maxLength':
      set({ maxLength: change.value % 4 === 0 ? null : change.value % 4 });
      break;
    case 'options':
      set({ options: [OPTION_VALUES[change.value % OPTION_VALUES.length] ?? 'idea'] });
      break;
    case 'removeField':
      target.fields.splice(index, 1);
      break;
    case 'nothing':
      break;
  }
  return copy;
}

/** A set of definitions, and a second one that is near it: the same, or a few changes away. */
const nearPair = fc
  .tuple(collectionSpecs, fc.array(mutation, { maxLength: 3 }))
  .map(([specs, changes]) => [specs, changes.reduce(mutate, specs)] as const);

const RUNS = { numRuns: 500 };

describe('the storage hash, for generated definitions', () => {
  test('what does not reach the database changes neither the hash nor the SQL', () => {
    fc.assert(
      fc.property(collectionSpecs, noise, noise, (specs, first, second) => {
        const left = modelOf(specs, first);
        const right = modelOf(specs, second);
        expect(hashStorageModel(right)).toBe(hashStorageModel(left));
        expect(createSql(right)).toBe(createSql(left));
        expect(diffStorageModels(left, right, { retired: new Set() })).toEqual({
          issues: [],
          operations: [],
        });
      }),
      RUNS,
    );
  });

  test('two models have one hash exactly when they give the same SQL for the same fields', () => {
    fc.assert(
      fc.property(nearPair, ([specsBefore, specsAfter]) => {
        const before = modelOf(specsBefore, QUIET);
        const after = modelOf(specsAfter, QUIET);
        const isSameHash = hashStorageModel(before) === hashStorageModel(after);
        const isSameDatabase =
          createSql(before) === createSql(after) && identity(before) === identity(after);
        expect(isSameHash).toBe(isSameDatabase);
      }),
      RUNS,
    );
  });

  test('the same holds for two sets of definitions that have nothing to do with each other', () => {
    fc.assert(
      fc.property(collectionSpecs, collectionSpecs, (specsBefore, specsAfter) => {
        const before = modelOf(specsBefore, QUIET);
        const after = modelOf(specsAfter, QUIET);
        expect(hashStorageModel(before) === hashStorageModel(after)).toBe(
          createSql(before) === createSql(after) && identity(before) === identity(after),
        );
      }),
      RUNS,
    );
  });

  test('a migration is written, or refused by name, exactly when the hash changes', () => {
    fc.assert(
      fc.property(nearPair, ([specsBefore, specsAfter]) => {
        const before = modelOf(specsBefore, QUIET);
        const after = modelOf(specsAfter, QUIET);
        // Everything is retired, so nothing is held back for that reason.
        const diff = diffStorageModels(before, after, { retired: everyId(before, after) });
        const isChange = diff.operations.length > 0 || diff.issues.length > 0;
        expect(isChange).toBe(hashStorageModel(before) !== hashStorageModel(after));
      }),
      RUNS,
    );
  });

  test('the generators do reach both answers', () => {
    const pairs = fc.sample(nearPair, 300);
    const same = pairs.filter(
      ([first, second]) =>
        hashStorageModel(modelOf(first, QUIET)) === hashStorageModel(modelOf(second, QUIET)),
    ).length;
    expect(same).toBeGreaterThan(20);
    expect(pairs.length - same).toBeGreaterThan(20);
  });
});
