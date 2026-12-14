import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import { slugLimit } from '../../schema/field-rules.ts';
import type { ConfigProblem } from '../../schema/validation/config-problem.ts';
import {
  columnName,
  identifierBytes,
  localeTableName,
  mainTableName,
  MAX_IDENTIFIER_BYTES,
  OBJECT_NAMES,
} from './database-names.ts';

// The storage model (plan repository, ADR 0052): what a set of definitions
// means for the database. Every table, column, constraint, index and grant,
// in both schemas. It is a pure function of the definitions; SQL is a pure
// function of the difference between two models; and the snapshot beside a
// migration (ADR 0050) is a model written as JSON.
//
// So a model holds plain JSON values only: no undefined, no Map, no class.
//
// Nothing in a model depends on an order that has no meaning in the
// database. Tables, columns, constraints, indexes and the values of an enum
// are sorted, so reordering the fields of a definition is not a change.

export type StorageSchema = 'content' | 'published';

export type ColumnType = 'uuid' | 'text' | 'date' | 'integer' | 'timestamptz(3)';

/** The collations a column may be declared with. A name from this list, never SQL text. */
export type ColumnCollation = 'C';

/** The defaults a column may have. A name from this list, never SQL text. */
export type ColumnDefault = 'uuidv7';

export interface StorageColumn {
  /**
   * What the column is, whatever it is called: the id of its field, or its
   * own name for a system column. The difference between two models matches
   * columns by key, which is how a rename is told from a drop and an add.
   */
  readonly key: string;
  readonly name: string;
  readonly type: ColumnType;
  readonly isNullable: boolean;
  readonly default: ColumnDefault | null;
  /**
   * The collation the column is declared with, or null for that of the
   * database. An enum and a slug are compared byte by byte (ADR 0077), and
   * the column says so, so that a filter, a sort and an index mean the same
   * comparison without naming it each time (ADR 0100).
   */
  readonly collation: ColumnCollation | null;
}

/** What a CHECK constraint enforces. A rule from this list, never SQL text. */
export type CheckRule =
  | { readonly rule: 'maxLength'; readonly column: string; readonly max: number }
  | { readonly rule: 'slugFormat'; readonly column: string }
  /** The column never holds the empty string: an empty text is no value (ADR 0097). */
  | { readonly rule: 'notEmpty'; readonly column: string }
  | { readonly rule: 'oneOf'; readonly column: string; readonly values: readonly string[] };

export type StorageConstraint =
  | { readonly kind: 'primaryKey'; readonly name: string; readonly columns: readonly string[] }
  | { readonly kind: 'unique'; readonly name: string; readonly columns: readonly string[] }
  | {
      readonly kind: 'foreignKey';
      readonly name: string;
      readonly columns: readonly string[];
      /** A table of the same schema: keys stay inside their schema (ADR 0026). */
      readonly referencedTable: string;
      readonly referencedColumns: readonly string[];
      readonly onDelete: 'cascade';
    }
  | { readonly kind: 'check'; readonly name: string; readonly check: CheckRule };

/**
 * How an index is ordered (ADR 0100). `ascending` is what PostgreSQL gives
 * when nothing is said: every column ascending, empty values last. It also
 * serves the opposite order of columns that are never empty, read
 * backwards. `descendingNullsLast` is every column descending with empty
 * values last, which no ascending index can give.
 */
export type IndexOrder = 'ascending' | 'descendingNullsLast';

export interface StorageIndex {
  readonly name: string;
  readonly isUnique: boolean;
  readonly columns: readonly string[];
  readonly order: IndexOrder;
}

export type GrantedRole = 'admin' | 'delivery';
export type TablePrivilege = 'select' | 'insert' | 'update' | 'delete';

export interface StorageGrant {
  readonly role: GrantedRole;
  readonly privileges: readonly TablePrivilege[];
}

export interface StorageTable {
  /** The collection id, with `/locales` for its locale table. Matches tables across a rename. */
  readonly key: string;
  readonly schema: StorageSchema;
  readonly name: string;
  readonly columns: readonly StorageColumn[];
  readonly constraints: readonly StorageConstraint[];
  readonly indexes: readonly StorageIndex[];
  readonly grants: readonly StorageGrant[];
}

export interface StorageModel {
  readonly modelVersion: 1;
  readonly tables: readonly StorageTable[];
}

/** The database before the first migration. */
export const EMPTY_STORAGE_MODEL: StorageModel = { modelVersion: 1, tables: [] };

export interface StorageModelResult {
  readonly problems: ConfigProblem[];
  /** `undefined` when there are problems. */
  readonly model: StorageModel | undefined;
}

/** Whether a column key is that of a field. System columns are keyed by their name. */
export function isFieldKey(key: string): boolean {
  return key.startsWith('fld_');
}

/** The collection a table belongs to. */
export function collectionIdOf(table: StorageTable): string {
  return table.key.split('/')[0] ?? table.key;
}

export function isLocaleTable(table: StorageTable): boolean {
  return table.key.endsWith('/locales');
}

/** Order by UTF-16 code unit: the same on every machine, whatever its locale. */
export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** `id` first, then by name. System columns start with `_`, which sorts before every letter. */
function compareColumns(left: StorageColumn, right: StorageColumn): number {
  if (left.name === 'id') return right.name === 'id' ? 0 : -1;
  if (right.name === 'id') return 1;
  return compareText(left.name, right.name);
}

function system(name: string, type: ColumnType, isNullable = false): StorageColumn {
  return { key: name, name, type, isNullable, default: null, collation: null };
}

const ID: StorageColumn = {
  key: 'id',
  name: 'id',
  type: 'uuid',
  isNullable: false,
  default: 'uuidv7',
  collation: null,
};

/** ADR 0038. The `_by` columns are null for system writes. */
const WORKING_COLUMNS: readonly StorageColumn[] = [
  ID,
  system('_version', 'integer'),
  system('_created_at', 'timestamptz(3)'),
  system('_updated_at', 'timestamptz(3)'),
  system('_created_by', 'uuid', true),
  system('_updated_by', 'uuid', true),
];

/**
 * What the working row records about the published one (ADR 0084): the
 * version that is published and when, or nothing for a draft. Only publish
 * and unpublish write them.
 */
const PUBLISHED_STATE_COLUMNS: readonly StorageColumn[] = [
  system('_published_at', 'timestamptz(3)', true),
  system('_published_version', 'integer', true),
];

const PUBLISHED_COLUMNS: readonly StorageColumn[] = [
  system('_published_at', 'timestamptz(3)'),
  system('_published_by', 'uuid', true),
  system('_published_version', 'integer'),
];

const LOCALE_COLUMNS: readonly StorageColumn[] = [
  ID,
  system('_document_id', 'uuid'),
  system('_locale', 'text'),
];

const WORKING_TIMES = ['_created_at', '_updated_at'] as const;
const PUBLISHED_TIMES = [...WORKING_TIMES, '_published_at'] as const;

const ADMIN_GRANT: StorageGrant = {
  role: 'admin',
  privileges: ['select', 'insert', 'update', 'delete'],
};
const DELIVERY_GRANT: StorageGrant = { role: 'delivery', privileges: ['select'] };

/** What one field contributes to the table it lives in. */
interface FieldStorage {
  readonly isLocalized: boolean;
  readonly isPrivate: boolean;
  readonly column: StorageColumn;
  readonly constraints: readonly StorageConstraint[];
  readonly indexes: readonly StorageIndex[];
}

function columnTypeOf(field: FieldDefinition): ColumnType {
  switch (field.type) {
    case 'text':
    case 'slug':
    case 'enum':
      return 'text';
    case 'date':
      return 'date';
  }
}

function checksOf(
  collectionId: string,
  field: FieldDefinition,
  column: string,
): StorageConstraint[] {
  const checks: StorageConstraint[] = [];
  const maxLength = (max: number): StorageConstraint => ({
    kind: 'check',
    name: OBJECT_NAMES.maxLength(collectionId, field.id),
    check: { rule: 'maxLength', column, max },
  });

  switch (field.type) {
    case 'text':
      if (field.maxLength !== undefined) checks.push(maxLength(field.maxLength));
      // An empty text is stored as no value (ADR 0097). The data layer
      // makes it so; the database holds the rule too.
      checks.push({
        kind: 'check',
        name: OBJECT_NAMES.notEmpty(collectionId, field.id),
        check: { rule: 'notEmpty', column },
      });
      break;
    case 'slug':
      // Every slug has a limit (ADR 0071).
      checks.push(maxLength(slugLimit(field)));
      checks.push({
        kind: 'check',
        name: OBJECT_NAMES.slugFormat(collectionId, field.id),
        check: { rule: 'slugFormat', column },
      });
      break;
    case 'enum':
      checks.push({
        kind: 'check',
        name: OBJECT_NAMES.enumOptions(collectionId, field.id),
        check: {
          rule: 'oneOf',
          column,
          // The order of options is for the form. In the database they are a set.
          values: field.options.map((option) => option.value).sort(compareText),
        },
      });
      break;
    case 'date':
      break;
  }
  return checks;
}

/**
 * Whether `index: true` on the field is built in this slice (ADR 0100): an
 * enum, a date or a slug that is not localized. Anything else with
 * `index: true` is refused by name where the tables are built.
 */
function isIndexable(field: FieldDefinition): boolean {
  return (
    field.index === true &&
    field.localized !== true &&
    (field.type === 'enum' || field.type === 'date' || field.type === 'slug')
  );
}

function storageOf(collectionId: string, name: string, field: FieldDefinition): FieldStorage {
  const column = columnName(name);

  const indexes: StorageIndex[] = [];
  if (field.unique !== undefined) {
    const isPerLocale = field.unique !== true && field.unique.scope.includes('locale');
    indexes.push({
      name: OBJECT_NAMES.unique(collectionId, field.id),
      isUnique: true,
      columns: isPerLocale ? ['_locale', column] : [column],
      order: 'ascending',
    });
  }
  // Two indexes, because empty values come last in both directions (ADR
  // 0076) and one index cannot be read both ways for that. Each ends with
  // the id, the last key of every sort.
  if (isIndexable(field)) {
    indexes.push(
      {
        name: OBJECT_NAMES.ascending(collectionId, field.id),
        isUnique: false,
        columns: [column, 'id'],
        order: 'ascending',
      },
      {
        name: OBJECT_NAMES.descending(collectionId, field.id),
        isUnique: false,
        columns: [column, 'id'],
        order: 'descendingNullsLast',
      },
    );
  }

  return {
    isLocalized: field.localized === true,
    isPrivate: field.private === true,
    // What "required" means in the database is decided with the write path
    // (prototype pull request 6). Until then every field column is nullable.
    column: {
      key: field.id,
      name: column,
      type: columnTypeOf(field),
      isNullable: true,
      default: null,
      collation: field.type === 'enum' || field.type === 'slug' ? 'C' : null,
    },
    constraints: checksOf(collectionId, field, column),
    indexes,
  };
}

function table(
  key: string,
  schema: StorageSchema,
  name: string,
  systemColumns: readonly StorageColumn[],
  systemConstraints: readonly StorageConstraint[],
  systemIndexes: readonly StorageIndex[],
  fields: readonly FieldStorage[],
): StorageTable {
  // A private field has no column in "published" (ADR 0033, 0053).
  const visible = schema === 'published' ? fields.filter((field) => !field.isPrivate) : fields;
  return {
    key,
    schema,
    name,
    columns: [...systemColumns, ...visible.map((field) => field.column)].sort(compareColumns),
    constraints: [...systemConstraints, ...visible.flatMap((field) => field.constraints)].sort(
      (left, right) => compareText(left.name, right.name),
    ),
    indexes: [...systemIndexes, ...visible.flatMap((field) => field.indexes)].sort((left, right) =>
      compareText(left.name, right.name),
    ),
    grants: schema === 'published' ? [ADMIN_GRANT, DELIVERY_GRANT] : [ADMIN_GRANT],
  };
}

function tablesOf(definition: CollectionDefinition, problems: ConfigProblem[]): StorageTable[] {
  const notSupported = (path: string, message: string): void => {
    problems.push({
      collection: definition.name,
      path,
      code: ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
      message,
    });
  };

  if (!definition.drafts) {
    notSupported(
      'drafts',
      'A collection without drafts cannot be migrated yet: it needs a view in "published", which the migration engine does not create yet.',
    );
    return [];
  }

  // An option that promises something the database does not hold yet is
  // refused, not ignored: whoever sets "versions" expects versions. Each one
  // arrives with the pull request that builds it, and changes the model then.
  if (definition.search !== undefined) {
    notSupported(
      'search',
      'Search cannot be migrated yet: the migration engine does not create what full-text search needs. Remove "search" until it is supported.',
    );
  }
  if (definition.versions !== undefined && definition.versions !== false) {
    notSupported(
      'versions',
      'Version history cannot be migrated yet: the migration engine does not create its table. Remove "versions" until it is supported.',
    );
  }
  if (definition.branchable === true) {
    notSupported(
      'branchable',
      'Branches cannot be migrated yet. Remove "branchable" until they are supported.',
    );
  }

  const fields: FieldStorage[] = [];
  for (const [name, field] of Object.entries(definition.fields)) {
    if (field.index === true && !isIndexable(field)) {
      notSupported(
        `fields.${name}.index`,
        field.localized === true
          ? 'An index on a localized field cannot be migrated yet: no index serves the read of a localized field as it is written today. Remove "index" until the migration engine supports it.'
          : `An index on a field of type "${field.type}" cannot be migrated yet: it needs one collation per locale. Remove "index" until the migration engine supports it.`,
      );
    }
    if (field.type === 'enum' && field.options.some((option) => option.value.includes('\0'))) {
      notSupported(
        `fields.${name}.options`,
        'An option value contains the NUL character, which PostgreSQL cannot store.',
      );
    }
    fields.push(storageOf(definition.id, name, field));
  }

  const main = mainTableName(definition.name);
  const locales = localeTableName(definition.name);
  const shared = fields.filter((field) => !field.isLocalized);
  const localized = fields.filter((field) => field.isLocalized);

  const mainKey: StorageConstraint = {
    kind: 'primaryKey',
    name: OBJECT_NAMES.mainPrimaryKey(definition.id),
    columns: ['id'],
  };
  const localeConstraints: StorageConstraint[] = [
    { kind: 'primaryKey', name: OBJECT_NAMES.localesPrimaryKey(definition.id), columns: ['id'] },
    {
      kind: 'foreignKey',
      name: OBJECT_NAMES.localesDocument(definition.id),
      columns: ['_document_id'],
      referencedTable: main,
      referencedColumns: ['id'],
      onDelete: 'cascade',
    },
    {
      kind: 'unique',
      name: OBJECT_NAMES.localesDocumentLocale(definition.id),
      columns: ['_document_id', '_locale'],
    },
  ];

  const tables: StorageTable[] = [];
  for (const schema of ['content', 'published'] as const) {
    const systemColumns =
      schema === 'published'
        ? [...WORKING_COLUMNS, ...PUBLISHED_COLUMNS]
        : [...WORKING_COLUMNS, ...PUBLISHED_STATE_COLUMNS];
    // The indexes every collection has (ADR 0100): the system times, each
    // with the id. The times are never empty, so one index serves both
    // directions. In "content" _published_at can be empty and no query
    // names it, so it has no index there.
    const times = schema === 'published' ? PUBLISHED_TIMES : WORKING_TIMES;
    const systemIndexes = times.map(
      (time): StorageIndex => ({
        name: OBJECT_NAMES.systemTime(definition.id, time),
        isUnique: false,
        columns: [time, 'id'],
        order: 'ascending',
      }),
    );
    tables.push(
      table(definition.id, schema, main, systemColumns, [mainKey], systemIndexes, shared),
    );
    // The locale table exists when the collection has a localized field, in
    // both schemas alike, also when every localized field is private.
    if (localized.length > 0) {
      tables.push(
        table(
          `${definition.id}/locales`,
          schema,
          locales,
          LOCALE_COLUMNS,
          localeConstraints,
          [],
          localized,
        ),
      );
    }
  }

  // PostgreSQL would cut a longer name without a word, and two long names
  // could then meet in one (ADR 0053).
  const tooLong = new Set<string>();
  for (const built of tables) {
    const names = [
      built.name,
      ...built.columns.map((column) => column.name),
      ...built.constraints.map((constraint) => constraint.name),
      ...built.indexes.map((index) => index.name),
    ];
    for (const name of names) {
      if (identifierBytes(name) > MAX_IDENTIFIER_BYTES) tooLong.add(name);
    }
  }
  for (const name of tooLong) {
    problems.push({
      collection: definition.name,
      path: 'name',
      code: ERROR_CODES.DB_MIGRATION_NAME_TOO_LONG,
      message: `The name "${name}" is ${identifierBytes(name)} bytes long. PostgreSQL allows ${MAX_IDENTIFIER_BYTES} and would cut it silently. Use a shorter name for the collection or the field.`,
    });
  }
  return tables;
}

/**
 * Builds the storage model of a set of definitions (plan repository, ADR 0052, 0053).
 *
 * The definitions must have passed the value check. What the migration
 * engine cannot express yet is reported as a problem that names it, never
 * approximated or ignored: a collection without drafts, an index on a
 * localized field or on text,
 * and the options search, versions and branchable.
 *
 * The function reads no file and no database.
 */
export function buildStorageModel(
  collections: readonly CollectionDefinition[],
): StorageModelResult {
  const problems: ConfigProblem[] = [];
  const tables = collections.flatMap((definition) => tablesOf(definition, problems));
  if (problems.length > 0) return { problems, model: undefined };

  tables.sort(
    (left, right) => compareText(left.schema, right.schema) || compareText(left.name, right.name),
  );
  return { problems, model: { modelVersion: 1, tables } };
}

function normalizeConstraint(constraint: StorageConstraint): StorageConstraint {
  switch (constraint.kind) {
    case 'primaryKey':
    case 'unique':
      return { kind: constraint.kind, name: constraint.name, columns: [...constraint.columns] };
    case 'foreignKey':
      return {
        kind: constraint.kind,
        name: constraint.name,
        columns: [...constraint.columns],
        referencedTable: constraint.referencedTable,
        referencedColumns: [...constraint.referencedColumns],
        onDelete: constraint.onDelete,
      };
    case 'check': {
      const check = constraint.check;
      const rule: CheckRule =
        check.rule === 'maxLength'
          ? { rule: check.rule, column: check.column, max: check.max }
          : check.rule === 'oneOf'
            ? { rule: check.rule, column: check.column, values: [...check.values] }
            : { rule: check.rule, column: check.column };
      return { kind: constraint.kind, name: constraint.name, check: rule };
    }
  }
}

/**
 * A model with its keys in one fixed order, and nothing in it but what a
 * model has. A model read from a snapshot file has the key order of that
 * file; the storage hash and the text of a snapshot must not depend on it.
 */
export function normalizeStorageModel(model: StorageModel): StorageModel {
  return {
    modelVersion: model.modelVersion,
    tables: model.tables.map((entry) => ({
      key: entry.key,
      schema: entry.schema,
      name: entry.name,
      columns: entry.columns.map((column) => ({
        key: column.key,
        name: column.name,
        type: column.type,
        isNullable: column.isNullable,
        default: column.default,
        collation: column.collation,
      })),
      constraints: entry.constraints.map(normalizeConstraint),
      indexes: entry.indexes.map((index) => ({
        name: index.name,
        isUnique: index.isUnique,
        columns: [...index.columns],
        order: index.order,
      })),
      grants: entry.grants.map((grant) => ({
        role: grant.role,
        privileges: [...grant.privileges],
      })),
    })),
  };
}
