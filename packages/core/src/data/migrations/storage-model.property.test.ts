import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { ID_ALPHABET } from '../../schema/validation/identifiers.ts';
import { diffStorageModels } from './diff-storage.ts';
import { renderMigrationSql } from './migration-sql.ts';
import { hashStorageModel } from './storage-hash.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';

// The storage hash is the version of a database (plan repository, ADR 0052).
// The danger is a field of a definition that changes the SQL and is not in
// the hash: such a change would pass without a migration. Examples cannot
// show that nothing is forgotten, so these tests generate definitions.

interface FieldSpec {
  readonly id: number;
  readonly name: string;
  readonly type: 'text' | 'slug' | 'enum' | 'date';
  readonly isLocalized: boolean;
  readonly isPrivate: boolean;
  readonly unique: 'no' | 'yes' | 'locale';
  readonly maxLength: number | null;
  readonly options: readonly string[];
}

interface CollectionSpec {
  readonly id: number;
  readonly name: string;
  readonly fields: readonly FieldSpec[];
}

/** What a definition may say without the database hearing of it. */
interface Noise {
  readonly hasLabels: boolean;
  readonly required: boolean | 'always';
  readonly isMultiline: boolean;
  readonly isReversed: boolean;
}

const FIELD_NAMES = ['title', 'slug', 'body', 'status', 'publishedOn', 'teaser', 'htmlUrl', 'note'];
const COLLECTION_NAMES = ['articles', 'blogPosts', 'pages', 'authors'];
const OPTION_VALUES = ['idea', 'ready', "it's", 'a\\b', 'Ž', ''];

function idOf(prefix: 'col' | 'fld', number: number): string {
  let text = '';
  let rest = number;
  for (let position = 0; position < 8; position += 1) {
    text = (ID_ALPHABET[rest % ID_ALPHABET.length] ?? '') + text;
    rest = Math.floor(rest / ID_ALPHABET.length);
  }
  return `${prefix}_${text}`;
}

function definitionOf(spec: CollectionSpec, noise: Noise): CollectionDefinition {
  const label = noise.hasLabels ? { label: { en: 'A label' } } : {};
  const entries = spec.fields.map((field): [string, unknown] => {
    const shared = {
      id: idOf('fld', field.id),
      ...label,
      required: noise.required,
      ...(field.isLocalized ? { localized: true } : {}),
      ...(field.isPrivate ? { private: true } : {}),
      ...(field.unique === 'no'
        ? {}
        : {
            unique: field.unique === 'locale' && field.isLocalized ? { scope: ['locale'] } : true,
          }),
    };
    const maxLength = field.maxLength === null ? {} : { maxLength: field.maxLength };
    switch (field.type) {
      case 'text':
        return [
          field.name,
          { ...shared, type: 'text', ...maxLength, multiline: noise.isMultiline },
        ];
      case 'slug':
        return [field.name, { ...shared, type: 'slug', from: 'title', ...maxLength }];
      case 'enum': {
        const options = field.options.map((value) => ({ value, ...label }));
        return [
          field.name,
          { ...shared, type: 'enum', options: noise.isReversed ? options.reverse() : options },
        ];
      }
      case 'date':
        return [field.name, { ...shared, type: 'date', min: '2020-01-01' }];
    }
  });
  return {
    schemaVersion: 1,
    id: idOf('col', spec.id),
    name: spec.name,
    labels: { singular: { en: 'One' }, plural: { en: 'Many' } },
    drafts: true,
    fields: Object.fromEntries(noise.isReversed ? entries.reverse() : entries),
  } as unknown as CollectionDefinition;
}

function modelOf(specs: readonly CollectionSpec[], noise: Noise): StorageModel {
  const collections = specs.map((spec) => definitionOf(spec, noise));
  const { model, issues } = buildStorageModel(
    noise.isReversed ? collections.reverse() : collections,
  );
  if (model === undefined) throw new Error(JSON.stringify(issues));
  return model;
}

const createSql = (model: StorageModel): string =>
  renderMigrationSql(
    diffStorageModels(EMPTY_STORAGE_MODEL, model, { retired: new Set() }).operations,
  );

/** Which field each column belongs to, and which collection each table. */
const identity = (model: StorageModel): string =>
  JSON.stringify(
    model.tables.map((table) => [
      table.schema,
      table.name,
      table.key,
      table.columns.map((column) => [column.name, column.key]),
    ]),
  );

const everyId = (...models: StorageModel[]): Set<string> =>
  new Set(
    models.flatMap((model) =>
      model.tables.flatMap((table) => [
        table.key.split('/')[0] ?? '',
        ...table.columns.map((column) => column.key),
      ]),
    ),
  );

// --- Generators ---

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

/** Field ids are unique across collections, as the validator requires: 100 apart. */
const collectionSpecs = fc
  .uniqueArray(
    fc.record({
      id: fc.integer({ min: 0, max: 3 }),
      name: fc.constantFrom(...COLLECTION_NAMES),
      fields: fc.uniqueArray(fieldSpec, { maxLength: 5, selector: (field) => field.name }),
    }),
    { maxLength: 3, selector: (collection) => collection.name },
  )
  .map((collections) => {
    const usedCollections = new Set<number>();
    return collections
      .filter((collection) => {
        if (usedCollections.has(collection.id)) return false;
        usedCollections.add(collection.id);
        return true;
      })
      .map((collection) => {
        const usedFields = new Set<number>();
        return {
          ...collection,
          fields: collection.fields
            .filter((field) => {
              if (usedFields.has(field.id)) return false;
              usedFields.add(field.id);
              return true;
            })
            .map((field) => ({ ...field, id: collection.id * 100 + field.id })),
        };
      });
  });

const noise = fc.record({
  hasLabels: fc.boolean(),
  required: fc.constantFrom(false, true, 'always' as const),
  isMultiline: fc.boolean(),
  isReversed: fc.boolean(),
});

const QUIET: Noise = { hasLabels: false, required: false, isMultiline: false, isReversed: false };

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
