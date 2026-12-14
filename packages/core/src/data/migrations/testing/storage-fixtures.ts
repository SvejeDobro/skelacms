import type { CollectionDefinition } from '../../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../../schema/field-definition.ts';
import { articles } from '../../../testing/collections/articles/collection.ts';
import { buildStorageModel, type StorageModel, type StorageTable } from '../storage-model.ts';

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

export function tableOf(model: StorageModel, schema: string, name: string): StorageTable {
  const found = model.tables.find((table) => table.schema === schema && table.name === name);
  if (found === undefined) throw new Error(`No table ${schema}.${name}.`);
  return found;
}

export const columnNamesOf = (table: StorageTable): string[] =>
  table.columns.map((column) => column.name);

export const ARTICLES = articles;
export const ARTICLE_FIELDS = articles.fields;
