import type { CollectionDefinition } from '../../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../../schema/field-definition.ts';
import { articles } from '../../../testing/collections/articles/collection.ts';
import { compareText } from '../../compare-text.ts';
import { shortestDecimal } from '../../decimal.ts';
import {
  fieldIdOf,
  furtherColumnKey,
  furtherColumnName,
  OBJECT_NAMES,
} from '../database-names.ts';
import { numericColumnType } from '../storage-column.ts';
import {
  buildStorageModel,
  collectionIdOf,
  isFieldKey,
  isLocaleTable,
  type StorageColumn,
  type StorageConstraint,
  type StorageIndex,
  type StorageModel,
  type StorageSchema,
  type StorageTable,
  type StorageView,
} from '../storage-model.ts';

// Helpers for the tests of the migration engine.

type Fields = Readonly<Record<string, FieldDefinition>>;

/** The articles collection with other fields, or other options. */
export function articlesWith(
  fields: Fields,
  options: Partial<Pick<CollectionDefinition, 'name' | 'id' | 'drafts'>> = {},
): CollectionDefinition {
  return { ...articles, ...options, fields };
}

/** The model of definitions that are expected to have one. */
export function modelOf(...collections: CollectionDefinition[]): StorageModel {
  const { model, problems } = buildStorageModel(collections);
  if (model === undefined) {
    throw new Error(`No model: ${problems.map((problem) => problem.message).join(' ')}`);
  }
  return model;
}

/** The system columns a view returns: of a main view, and of a view of locales (ADR 0187). */
const VIEW_SYSTEM_COLUMNS = {
  main: ['id', '_created_at', '_updated_at'],
  locales: ['_document_id', '_locale'],
} as const;

/**
 * A model with the views of collections without drafts that are delivered
 * (plan repository, ADR 0187), **written by hand, as the builder of the
 * model will write them once the option `delivery` exists.** Until then a
 * model with a view is made here and nowhere else.
 *
 * A main view returns `id`, `_created_at`, `_updated_at` and every column
 * of every field that is not private; a view of locales `_document_id`,
 * `_locale` and every column of every localized field that is not
 * private, and is there only when there is such a field.
 */
export function withViews(model: StorageModel, ...delivered: CollectionDefinition[]): StorageModel {
  const views = delivered.flatMap((definition) => {
    const privateIds = new Set(
      Object.values(definition.fields)
        .filter((field) => field.private === true)
        .map((field) => field.id as string),
    );
    return model.tables
      .filter((table) => table.schema === 'content' && collectionIdOf(table) === definition.id)
      .flatMap((table): StorageView[] => {
        const ofLocales = isLocaleTable(table);
        const system: readonly string[] = VIEW_SYSTEM_COLUMNS[ofLocales ? 'locales' : 'main'];
        const isPublic = (column: StorageColumn): boolean =>
          isFieldKey(column.key) && !privateIds.has(fieldIdOf(column.key));
        if (ofLocales && !table.columns.some(isPublic)) return [];
        return [
          {
            key: table.key,
            schema: 'published',
            name: table.name,
            table: table.name,
            columns: table.columns
              .filter((column) => system.includes(column.name) || isPublic(column))
              .map((column) => ({ key: column.key, name: column.name })),
            grants: [{ role: 'delivery', privileges: ['select'] }],
          },
        ];
      });
  });
  return { ...model, views: views.sort((left, right) => compareText(left.name, right.name)) };
}

export function tableOf(model: StorageModel, schema: string, name: string): StorageTable {
  const found = model.tables.find((table) => table.schema === schema && table.name === name);
  if (found === undefined) throw new Error(`No table ${schema}.${name}.`);
  return found;
}

export const columnNamesOf = (table: StorageTable): string[] =>
  table.columns.map((column) => column.name);

/** The largest amount of a money field: what a client can turn into a number (ADR 0149). */
export const MAX_AMOUNT = Number.MAX_SAFE_INTEGER;

export interface MoneyField {
  readonly id: string;
  /** The name of its first column. */
  readonly name: string;
  readonly currencies?: readonly string[];
  readonly isPrivate?: boolean;
}

/**
 * What a money field puts into a table, built by hand **exactly as ADR 0149
 * says** (plan repository, ADR 0156): the amount as `bigint`, the currency
 * as `text COLLATE "C"` in a further column of the same field, the range of
 * the amount, the currency as one of a list, and "both empty or both set".
 *
 * No field type builds this yet. When `money` does, a test holds its model
 * equal to this one, so the migration engine was tested on the real shape.
 */
export function moneyStorage(
  collectionId: string,
  field: MoneyField,
): { readonly columns: StorageColumn[]; readonly constraints: StorageConstraint[] } {
  const currency = furtherColumnName(field.name, 'currency');
  return {
    columns: [
      {
        key: field.id,
        name: field.name,
        type: 'bigint',
        isNullable: true,
        default: null,
        collation: null,
      },
      {
        key: furtherColumnKey(field.id, 'currency'),
        name: currency,
        type: 'text',
        isNullable: true,
        default: null,
        collation: 'C',
      },
    ],
    constraints: [
      {
        kind: 'check',
        name: OBJECT_NAMES.range(collectionId, field.id),
        check: { rule: 'range', column: field.name, min: -MAX_AMOUNT, max: MAX_AMOUNT },
      },
      {
        kind: 'check',
        name: OBJECT_NAMES.furtherColumn(collectionId, field.id, 'currency'),
        check: { rule: 'oneOf', column: currency, values: [...(field.currencies ?? ['EUR', 'USD'])] },
      },
      {
        kind: 'check',
        name: OBJECT_NAMES.together(collectionId, field.id),
        check: { rule: 'together', columns: [field.name, currency] },
      },
    ],
  };
}

/** A model with money fields added to the main tables of a collection, sorted as a built model is. */
export function withMoney(
  model: StorageModel,
  collectionId: string,
  ...fields: MoneyField[]
): StorageModel {
  const inSchema = (schema: StorageSchema): MoneyField[] =>
    fields.filter((field) => schema === 'content' || field.isPrivate !== true);
  return {
    ...model,
    tables: model.tables.map((table) => {
      if (table.key !== collectionId) return table;
      const added = inSchema(table.schema).map((field) => moneyStorage(collectionId, field));
      return {
        ...table,
        columns: [...table.columns, ...added.flatMap((one) => one.columns)].sort((left, right) =>
          left.name === 'id' ? -1 : right.name === 'id' ? 1 : compareText(left.name, right.name),
        ),
        constraints: [...table.constraints, ...added.flatMap((one) => one.constraints)].sort(
          (left, right) => compareText(left.name, right.name),
        ),
      };
    }),
  };
}

export interface InstantField {
  readonly id: string;
  readonly name: string;
  readonly min?: string;
  readonly max?: string;
}

/**
 * A model with columns of instants added to the main tables of a
 * collection, each with the limits of ADR 0152 in a `CHECK`, built by hand
 * as `withMoney` is: no field type builds it yet. When `datetime` does, a
 * test holds its model equal to this one.
 */
export function withInstants(
  model: StorageModel,
  collectionId: string,
  ...fields: InstantField[]
): StorageModel {
  return {
    ...model,
    tables: model.tables.map((table) => {
      if (table.key !== collectionId) return table;
      const columns: StorageColumn[] = fields.map((field) => ({
        key: field.id,
        name: field.name,
        type: 'timestamptz(3)',
        isNullable: true,
        default: null,
        collation: null,
      }));
      const constraints: StorageConstraint[] = fields
        .filter((field) => field.min !== undefined || field.max !== undefined)
        .map((field) => ({
          kind: 'check',
          name: OBJECT_NAMES.range(collectionId, field.id),
          check: {
            rule: 'instantRange',
            column: field.name,
            ...(field.min === undefined ? {} : { min: field.min }),
            ...(field.max === undefined ? {} : { max: field.max }),
          },
        }));
      return {
        ...table,
        columns: [...table.columns, ...columns].sort((left, right) =>
          left.name === 'id' ? -1 : right.name === 'id' ? 1 : compareText(left.name, right.name),
        ),
        constraints: [...table.constraints, ...constraints].sort((left, right) =>
          compareText(left.name, right.name),
        ),
      };
    }),
  };
}

export interface JsonField {
  readonly id: string;
  readonly name: string;
}

/**
 * A model with json columns added to the main table of a collection, built
 * by hand (plan repository, ADR 0174): the column and the constraint on the
 * top of its value, before a field type makes them.
 */
export function withJson(
  model: StorageModel,
  collectionId: string,
  ...fields: JsonField[]
): StorageModel {
  return {
    ...model,
    tables: model.tables.map((table) => {
      if (table.key !== collectionId) return table;
      const columns: StorageColumn[] = fields.map((field) => ({
        key: field.id,
        name: field.name,
        type: 'jsonb',
        isNullable: true,
        default: null,
        collation: null,
      }));
      const constraints: StorageConstraint[] = fields.map((field) => ({
        kind: 'check',
        name: OBJECT_NAMES.jsonTop(collectionId, field.id),
        check: { rule: 'jsonTop', column: field.name },
      }));
      return {
        ...table,
        columns: [...table.columns, ...columns].sort((left, right) =>
          left.name === 'id' ? -1 : right.name === 'id' ? 1 : compareText(left.name, right.name),
        ),
        constraints: [...table.constraints, ...constraints].sort((left, right) =>
          compareText(left.name, right.name),
        ),
      };
    }),
  };
}

export interface TextListField {
  readonly id: string;
  readonly name: string;
  /** The values an element may be. */
  readonly options: readonly string[];
  /** A GIN index over the elements (ADR 0182). */
  readonly index?: boolean;
}

/**
 * A model with columns that hold a list of texts added to the main table
 * of a collection, in both schemas, built by hand (plan repository, ADR
 * 0181, 0182): the column, its two constraints and its GIN index, before a
 * field type makes them.
 */
export function withTextLists(
  model: StorageModel,
  collectionId: string,
  ...fields: TextListField[]
): StorageModel {
  return {
    ...model,
    tables: model.tables.map((table) => {
      if (table.key !== collectionId) return table;
      const columns: StorageColumn[] = fields.map((field) => ({
        key: field.id,
        name: field.name,
        type: 'text[]',
        isNullable: true,
        default: null,
        collation: 'C',
      }));
      const constraints: StorageConstraint[] = fields.flatMap((field) => [
        {
          kind: 'check',
          name: OBJECT_NAMES.listShape(collectionId, field.id),
          check: { rule: 'listShape', column: field.name },
        },
        {
          kind: 'check',
          name: OBJECT_NAMES.enumOptions(collectionId, field.id),
          check: {
            rule: 'listOf',
            column: field.name,
            values: [...field.options].sort(compareText),
          },
        },
      ]);
      const indexes: StorageIndex[] = fields
        .filter((field) => field.index === true)
        .map((field) => ({
          name: OBJECT_NAMES.gin(collectionId, field.id),
          isUnique: false,
          columns: [field.name],
          order: 'ascending',
          method: 'gin',
        }));
      return {
        ...table,
        columns: [...table.columns, ...columns].sort((left, right) =>
          left.name === 'id' ? -1 : right.name === 'id' ? 1 : compareText(left.name, right.name),
        ),
        constraints: [...table.constraints, ...constraints].sort((left, right) =>
          compareText(left.name, right.name),
        ),
        indexes: [...table.indexes, ...indexes].sort((left, right) =>
          compareText(left.name, right.name),
        ),
      };
    }),
  };
}

export interface DecimalField {
  readonly id: string;
  readonly name: string;
  readonly precision: number;
  readonly scale: number;
  /** As a definition may write it: `0.50` and `0.5` are one limit. */
  readonly min?: string;
  readonly max?: string;
}

/**
 * A model with `numeric` columns added to the main tables of a collection,
 * each with the limits of ADR 0150 in a `CHECK`, held in their shortest
 * form (ADR 0165). Built by hand as `withMoney` is: no field type builds
 * it yet. When `decimal` does, a test holds its model equal to this one.
 */
export function withDecimals(
  model: StorageModel,
  collectionId: string,
  ...fields: DecimalField[]
): StorageModel {
  return {
    ...model,
    tables: model.tables.map((table) => {
      if (table.key !== collectionId) return table;
      const columns: StorageColumn[] = fields.map((field) => ({
        key: field.id,
        name: field.name,
        type: numericColumnType(field.precision, field.scale),
        isNullable: true,
        default: null,
        collation: null,
      }));
      const constraints: StorageConstraint[] = fields
        .filter((field) => field.min !== undefined || field.max !== undefined)
        .map((field) => ({
          kind: 'check',
          name: OBJECT_NAMES.range(collectionId, field.id),
          check: {
            rule: 'decimalRange',
            column: field.name,
            ...(field.min === undefined ? {} : { min: shortestDecimal(field.min) }),
            ...(field.max === undefined ? {} : { max: shortestDecimal(field.max) }),
          },
        }));
      return {
        ...table,
        columns: [...table.columns, ...columns].sort((left, right) =>
          left.name === 'id' ? -1 : right.name === 'id' ? 1 : compareText(left.name, right.name),
        ),
        constraints: [...table.constraints, ...constraints].sort((left, right) =>
          compareText(left.name, right.name),
        ),
      };
    }),
  };
}

export const ARTICLES = articles;
export const ARTICLE_FIELDS = articles.fields;
