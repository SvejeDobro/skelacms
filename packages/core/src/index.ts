export { ERROR_CODES } from './errors/error-codes.ts';
export type { ErrorCode } from './errors/error-codes.ts';
export { defineCollection } from './schema/collection-definition.ts';
export { generateId } from './schema/generate-id.ts';
export { hashDefinition } from './schema/hash-definition.ts';
export type {
  CollectionDefinition,
  SearchField,
  SortRule,
  VersionRetention,
} from './schema/collection-definition.ts';
export type {
  DateField,
  EnumField,
  EnumOption,
  FieldDefinition,
  FieldDefinitions,
  FieldType,
  LocalizedText,
  Required,
  SlugField,
  TextField,
  Unique,
} from './schema/field-definition.ts';
export type { InferDocument, Perspective } from './schema/infer-document.ts';
export { SCHEMA_VERSION } from './schema/schema-version.ts';
export type { ConfigIssue, SourcePosition } from './schema/validation/config-issue.ts';
export type { IdPrefix } from './schema/validation/identifiers.ts';
export { checkSchemaLock } from './schema/validation/lockfile/check-schema-lock.ts';
export { LOCKFILE_NAME, readLockedIds } from './schema/validation/lockfile/schema-lockfile.ts';
export type { LockedIds } from './schema/validation/lockfile/schema-lockfile.ts';
export { updateSchemaLock } from './schema/validation/lockfile/update-schema-lock.ts';
export type {
  SchemaLockInput,
  SchemaLockResult,
} from './schema/validation/lockfile/update-schema-lock.ts';
export { validateCollections } from './schema/validation/validate-collections.ts';
export type { ValidationOptions } from './schema/validation/validate-collections.ts';
