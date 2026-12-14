import { toSnakeCase } from '../../schema/validation/identifiers.ts';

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
  range: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_range_check`,
  unique: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_key`,
  /** The two indexes of `index: true` (ADR 0100). */
  ascending: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_asc_idx`,
  descending: (collectionId: string, fieldId: string) => `${collectionId}_${fieldId}_desc_idx`,
  /** The index on a system time and the id: `_created_at` gives `<collection>_created_at_idx`. */
  systemTime: (collectionId: string, column: string) => `${collectionId}${column}_idx`,
} as const;
