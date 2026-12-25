import { compositeName } from '../../schema/composite-names.ts';
import { toSnakeCase } from '../../schema/validation/identifiers.ts';
import type { ColumnSuffix } from './storage-column.ts';

// The names of database objects (plan repository, ADR 0026, 0042, 0053).
//
// Tables and columns are named after collections and fields, so SQL stays
// readable. Constraints and indexes are named after ids, so renaming a field
// or a collection renames a column or a table and nothing else.
//
// These names are public from the first migration: they appear in SQL that
// others read. Changing a pattern here is a migration for every installation.

/** PostgreSQL cuts an identifier at 63 bytes, silently. We refuse a longer one (ADR 0053). */
export const MAX_IDENTIFIER_BYTES = 63;

const LOCALES_SUFFIX = '__locales';

export function identifierBytes(name: string): number {
  return new TextEncoder().encode(name).length;
}

export function mainTableName(collectionName: string): string {
  return toSnakeCase(collectionName);
}

export function localeTableName(collectionName: string): string {
  return `${toSnakeCase(collectionName)}${LOCALES_SUFFIX}`;
}

export function columnName(fieldName: string): string {
  return toSnakeCase(fieldName);
}

/**
 * The name of a further column of a field (ADR 0156): the name of its first
 * column, an underscore and the suffix. A name, so it needs no quoting to
 * be read; the key of the column is another thing (`furtherColumnKey`).
 */
export function furtherColumnName(firstColumn: string, suffix: ColumnSuffix): string {
  return `${firstColumn}_${suffix}`;
}

/**
 * The key of a further column of a field in the storage model (ADR 0156):
 * the id of the field, a slash and the suffix. The first column of a field
 * has the id alone, as it always had, so no model of one-column fields
 * changed its hash.
 */
export function furtherColumnKey(fieldId: string, suffix: ColumnSuffix): string {
  return `${fieldId}/${suffix}`;
}

/** The field a column belongs to, from its key; for a system column, the key itself. */
export function fieldIdOf(columnKey: string): string {
  return columnKey.split('/')[0] ?? columnKey;
}

/** Names of the constraints and indexes of a collection's tables. */
export const OBJECT_NAMES = {
  mainPrimaryKey: (collectionId: string) => `${collectionId}_pk`,
  localesPrimaryKey: (collectionId: string) => `${collectionId}_locales_pk`,
  /** The locale table's reference to its document. */
  localesDocument: (collectionId: string) => `${collectionId}_locales_document_fk`,
  /** One row per document and locale. */
  localesDocumentLocale: (collectionId: string) => `${collectionId}_locales_document_locale_key`,
  maxLength: (collectionId: string, fieldId: string) =>
    `${collectionId}_${fieldId}_max_length_check`,
  slugFormat: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_format_check`,
  notEmpty: (collectionId: string, fieldId: string) =>
    `${collectionId}_${fieldId}_not_empty_check`,
  enumOptions: (collectionId: string, fieldId: string) =>
    `${collectionId}_${fieldId}_options_check`,
  /** A list is not empty, of one dimension and counted from 1 (ADR 0181). */
  listShape: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_list_check`,
  /** The top of a JSON value is an object or a list (ADR 0174). */
  jsonTop: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_top_check`,
  range: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_range_check`,
  /** A unique constraint over several fields, from the ids of its fields in any order (ADR 0157). */
  compositeUnique: (collectionId: string, fieldIds: readonly string[]) =>
    compositeName(collectionId, 'key', fieldIds),
  /** An index over several fields, from the ids of its fields in their order (ADR 0157). */
  compositeIndex: (collectionId: string, fieldIds: readonly string[]) =>
    compositeName(collectionId, 'idx', fieldIds),
  /** The columns of a field that are empty together or set together (ADR 0156). */
  together: (collectionId: string, fieldId: string) =>
    `${collectionId}_${fieldId}_together_check`,
  /** A rule of a further column of a field, named by the suffix of the column (ADR 0156). */
  furtherColumn: (collectionId: string, fieldId: string, suffix: ColumnSuffix) =>
    `${collectionId}_${fieldId}_${suffix}_check`,
  unique: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_key`,
  /** The two indexes of `index: true` (ADR 0100). */
  ascending: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_asc_idx`,
  descending: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_desc_idx`,
  /** The one index of `index: true` on a list: a GIN index over its elements (ADR 0182). */
  gin: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_gin_idx`,
  /** The index on a system time and the id: `_created_at` gives `<collection>_created_at_idx`. */
  systemTime: (collectionId: string, column: string) => `${collectionId}${column}_idx`,
} as const;
