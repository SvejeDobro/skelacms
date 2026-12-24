import type { CollectionDefinition } from '../../../schema/collection-definition.ts';
import { ID_ALPHABET } from '../../../schema/validation/identifiers.ts';
import { diffStorageModels } from '../diff-storage.ts';
import { renderMigrationSql } from '../migration-sql.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL, type StorageModel } from '../storage-model.ts';

// Specifications of definitions for the tests of the migration engine, and
// what turns one into a definition, a model and SQL. The generators of
// specifications are in storage-arbitraries.ts.

export interface FieldSpec {
  readonly id: number;
  readonly name: string;
  readonly type: 'text' | 'slug' | 'enum' | 'date' | 'datetime' | 'integer' | 'decimal' | 'boolean' | 'money' | 'json';
  readonly isLocalized: boolean;
  readonly isPrivate: boolean;
  readonly unique: 'no' | 'yes' | 'locale';
  /** `index: true`, where the migration engine builds one: not on a localized field and not on text (ADR 0100). */
  readonly isIndexed: boolean;
  readonly maxLength: number | null;
  readonly options: readonly string[];
  /** The limits of a number: both, in any order, or one, which `hasUpperLimitOnly` makes the upper one. */
  readonly limits: readonly number[];
  readonly hasUpperLimitOnly: boolean;
}

export interface CollectionSpec {
  readonly id: number;
  readonly name: string;
  readonly fields: readonly FieldSpec[];
}

/** What a definition may say without the database hearing of it. */
export interface Noise {
  readonly hasLabels: boolean;
  readonly required: boolean | 'always';
  readonly isMultiline: boolean;
  readonly isReversed: boolean;
}

export const FIELD_NAMES = [
  'title',
  'slug',
  'body',
  'status',
  'publishedOn',
  'teaser',
  'htmlUrl',
  'note',
];
export const COLLECTION_NAMES = ['articles', 'blogPosts', 'pages', 'authors'];
export const OPTION_VALUES = ['idea', 'ready', "it's", 'a\\b', 'Ž', ''];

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
      ...(field.isIndexed && !field.isLocalized && field.type !== 'text' ? { index: true } : {}),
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
      case 'datetime': {
        // None, the lower, or both limits, by how many limits the
        // specification has: one whole second and one with a fraction,
        // which PostgreSQL writes back in two forms (ADR 0160).
        const limits = {
          ...(field.limits.length > 0 ? { min: '2000-01-01T00:00:00.000Z' } : {}),
          ...(field.limits.length > 1 ? { max: '2099-12-31T23:59:59.500Z' } : {}),
        };
        return [field.name, { ...shared, type: 'datetime', ...limits }];
      }
      case 'integer': {
        const [first, second] = field.limits;
        const limits =
          first === undefined
            ? {}
            : second === undefined
              ? field.hasUpperLimitOnly
                ? { max: first }
                : { min: first }
              : { min: Math.min(first, second), max: Math.max(first, second) };
        return [field.name, { ...shared, type: 'integer', ...limits, default: limits.min }];
      }
      case 'decimal': {
        // The scale from the length the specification has, and the limits
        // from its numbers, with a half and a zero that changes nothing: a
        // limit is held in its shortest form and written back by
        // PostgreSQL in the form of the column (ADR 0165).
        const scale = field.maxLength ?? 0;
        const written = (limit: number): string =>
          scale === 0 ? String(limit) : `${String(limit)}.5${scale > 1 ? '0' : ''}`;
        const [first, second] = field.limits;
        const limits =
          first === undefined
            ? {}
            : second === undefined
              ? field.hasUpperLimitOnly
                ? { max: written(first) }
                : { min: written(first) }
              : {
                  min: written(Math.min(first, second)),
                  max: written(Math.max(first, second)),
                };
        return [field.name, { ...shared, type: 'decimal', precision: 14, scale, ...limits }];
      }
      case 'boolean': {
        // A boolean takes no index and is never unique (ADR 0147): neither
        // is asked for. A default changes nothing the database is told.
        const allowed = Object.fromEntries(
          Object.entries(shared).filter(([option]) => option !== 'index' && option !== 'unique'),
        );
        return [field.name, { ...allowed, type: 'boolean', default: field.isIndexed }];
      }
      case 'money': {
        // Two columns for one field (ADR 0149, 0156). As many currencies
        // as the specification has options: one, which is the case that
        // takes an index; several of the same decimals, which take limits;
        // and three of three decimals, which take none (ADR 0169). Never unique.
        const currencies = (
          [['EUR'], ['EUR', 'USD'], ['EUR', 'JPY', 'BHD'], ['CHF', 'EUR', 'GBP', 'USD']] as const
        )[field.options.length - 1] ?? ['EUR'];
        const allowed = Object.fromEntries(
          Object.entries(shared).filter(
            ([option]) => option !== 'unique' && (option !== 'index' || currencies.length === 1),
          ),
        );
        const [first, second] = currencies.length === 3 ? [] : field.limits;
        const limits =
          first === undefined
            ? {}
            : second === undefined
              ? field.hasUpperLimitOnly
                ? { max: String(first) }
                : { min: String(first) }
              : {
                  min: String(Math.min(first, second)),
                  max: String(Math.max(first, second)),
                };
        return [field.name, { ...allowed, type: 'money', currencies, ...limits }];
      }
      case 'json': {
        // One jsonb column with a CHECK for its top (ADR 0174). Never
        // indexed and never unique; its limit of bytes is no part of the
        // storage, so one that differs leaves the model as it is.
        const allowed = Object.fromEntries(
          Object.entries(shared).filter(([option]) => option !== 'index' && option !== 'unique'),
        );
        const maxBytes = field.maxLength === null ? {} : { maxBytes: field.maxLength * 1000 };
        return [field.name, { ...allowed, type: 'json', ...maxBytes }];
      }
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

export function modelOfSpecs(specs: readonly CollectionSpec[], noise: Noise): StorageModel {
  const collections = specs.map((spec) => definitionOf(spec, noise));
  const { model, problems } = buildStorageModel(
    noise.isReversed ? collections.reverse() : collections,
  );
  if (model === undefined) throw new Error(JSON.stringify(problems));
  return model;
}

/**
 * A model under names of its own: a prefix for everything whose name a
 * schema holds. That is every table, every index, and every primary key
 * and unique constraint, since PostgreSQL makes an index of the same name
 * for each of those. A CHECK and a foreign key are named within their
 * table and stay as they are. A test that makes generated
 * models in a real database gives each of its tests another prefix, so no
 * test meets a name of another one, not even one left in an open transaction.
 */
export function withOwnNames(model: StorageModel, prefix: string): StorageModel {
  const own = (name: string): string => `${prefix}_${name}`;
  return {
    ...model,
    tables: model.tables.map((table) => ({
      ...table,
      name: own(table.name),
      constraints: table.constraints.map((constraint) =>
        constraint.kind === 'foreignKey'
          ? { ...constraint, referencedTable: own(constraint.referencedTable) }
          : constraint.kind === 'check'
            ? constraint
            : { ...constraint, name: own(constraint.name) },
      ),
      indexes: table.indexes.map((index) => ({ ...index, name: own(index.name) })),
    })),
  };
}

export const createSql = (model: StorageModel): string =>
  renderMigrationSql(
    diffStorageModels(EMPTY_STORAGE_MODEL, model, { retired: new Set() }).operations,
  );

/** Which field each column belongs to, and which collection each table. */
export const identity = (model: StorageModel): string =>
  JSON.stringify(
    model.tables.map((table) => [
      table.schema,
      table.name,
      table.key,
      table.columns.map((column) => [column.name, column.key]),
    ]),
  );

export const everyId = (...models: StorageModel[]): Set<string> =>
  new Set(
    models.flatMap((model) =>
      model.tables.flatMap((table) => [
        table.key.split('/')[0] ?? '',
        // Retiring is by field: a further column of a field has its id before the slash (ADR 0156).
        ...table.columns.map((column) => column.key.split('/')[0] ?? ''),
      ]),
    ),
  );

/**
 * Makes ids unique, as the validator requires: a collection id is used once,
 * and field ids are unique across collections, 100 apart.
 */
export function withUniqueIds(collections: readonly CollectionSpec[]): CollectionSpec[] {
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
}

export const QUIET: Noise = {
  hasLabels: false,
  required: false,
  isMultiline: false,
  isReversed: false,
};
