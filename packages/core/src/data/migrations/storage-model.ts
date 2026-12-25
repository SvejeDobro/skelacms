import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { compositeOrder } from '../../schema/composite-names.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import { reachesPublished } from '../../schema/reaches-published.ts';
import { compareText } from '../compare-text.ts';
import type { IndexMethod } from '../field-types/data-part.ts';
import { withDataPart } from '../field-types/data-parts.ts';
import type { ConfigProblem } from '../../schema/validation/config-problem.ts';
import {
  columnName,
  furtherColumnKey,
  furtherColumnName,
  identifierBytes,
  localeTableName,
  mainTableName,
  MAX_IDENTIFIER_BYTES,
  OBJECT_NAMES,
} from './database-names.ts';
import type { CheckRule, ColumnCollation, ColumnSuffix, ColumnType } from './storage-column.ts';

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
  /**
   * `gin` for the index of a list (ADR 0182), which serves "holds" and
   * "holds any of" and no order. Left out for a B-tree, which is every
   * other index: a model without a list is word for word what it was, and
   * so is its hash. A GIN index is never unique and its order is
   * `ascending`, which says nothing here.
   */
  readonly method?: 'gin';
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

/** A column a view returns: a column of its table, by its key and under its own name. */
export interface StorageViewColumn {
  readonly key: string;
  readonly name: string;
}

/**
 * What is granted on a view: `SELECT` to the delivery role, and that is
 * the only value there is (plan repository, ADR 0187). PostgreSQL would
 * let a row be written through such a view, and a view reads `content` as
 * its owner, so no other grant can be written in a model.
 */
export interface StorageViewGrant {
  readonly role: 'delivery';
  readonly privileges: readonly ['select'];
}

/**
 * A view of `published` over one table of `content` (plan repository, ADR
 * 0187, 0188): named columns of that table, under their own names, and
 * nothing else. It is how the delivery role reads a collection without
 * drafts that is delivered.
 *
 * A view has no type, no constraint and no index of its own: each column
 * is the column of the table with the same key.
 */
export interface StorageView {
  /** The collection id, with `/locales` for the view of locales: the key of the table it reads. */
  readonly key: string;
  readonly schema: 'published';
  readonly name: string;
  /** The table of `content` it reads, by its name. */
  readonly table: string;
  /** In the order the view returns them. */
  readonly columns: readonly StorageViewColumn[];
  readonly grants: readonly StorageViewGrant[];
}

export interface StorageModel {
  readonly modelVersion: 1;
  readonly tables: readonly StorageTable[];
  /**
   * The views, sorted by name (ADR 0188). Left out of a model that has
   * none: such a model is word for word what it was before views, and so
   * is its hash.
   */
  readonly views?: readonly StorageView[];
}

/** The database before the first migration. */
export const EMPTY_STORAGE_MODEL: StorageModel = { modelVersion: 1, tables: [] };

export interface StorageModelResult {
  readonly problems: ConfigProblem[];
  /** `undefined` when there are problems. */
  readonly model: StorageModel | undefined;
}

/**
 * Whether a column key is that of a field. System columns are keyed by
 * their name. A field may own several columns (ADR 0156): the key of its
 * first is its id, the key of a further one its id, a slash and a suffix,
 * and `fieldIdOf` gives the field of either.
 */
export function isFieldKey(key: string): boolean {
  return key.startsWith('fld_');
}

/** The collection a table belongs to, or a view. */
export function collectionIdOf(table: Pick<StorageTable, 'key'>): string {
  return table.key.split('/')[0] ?? table.key;
}

/** Whether a table is the locale table of its collection, or a view the view of locales. */
export function isLocaleTable(table: Pick<StorageTable, 'key'>): boolean {
  return table.key.endsWith('/locales');
}

/** Order by UTF-16 code unit: the same on every machine, whatever its locale. */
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
const VIEW_GRANT: StorageViewGrant = { role: 'delivery', privileges: ['select'] };

/**
 * The system columns a view returns, each by its name (plan repository,
 * ADR 0187). **Written out, and never "every system column but some":** a
 * system column that is added to a table later reaches no view until its
 * name is added here. So a view has no `_version`, no `_created_by` and
 * no `_updated_by`, and a view of locales not the `id` of its row.
 */
const VIEW_SYSTEM_COLUMNS = {
  main: ['id', '_created_at', '_updated_at'],
  locales: ['_document_id', '_locale'],
} as const;

/** What one field contributes to the table it lives in. */
interface FieldStorage {
  readonly isLocalized: boolean;
  readonly isPrivate: boolean;
  /** The column of the field, and the further ones of a type that has them (ADR 0156, 0171). */
  readonly columns: readonly StorageColumn[];
  readonly constraints: readonly StorageConstraint[];
  readonly indexes: readonly StorageIndex[];
}

/**
 * The name of the constraint that holds a rule of a field. A rule of a
 * further column is named by the suffix of that column (ADR 0156).
 */
function checkName(
  collectionId: string,
  fieldId: string,
  check: CheckRule,
  further: ReadonlyMap<string, ColumnSuffix>,
): string {
  const suffix = check.rule === 'together' ? undefined : further.get(check.column);
  if (suffix !== undefined) return OBJECT_NAMES.furtherColumn(collectionId, fieldId, suffix);
  switch (check.rule) {
    case 'maxLength':
      return OBJECT_NAMES.maxLength(collectionId, fieldId);
    case 'notEmpty':
      return OBJECT_NAMES.notEmpty(collectionId, fieldId);
    case 'slugFormat':
      return OBJECT_NAMES.slugFormat(collectionId, fieldId);
    case 'jsonTop':
      return OBJECT_NAMES.jsonTop(collectionId, fieldId);
    case 'oneOf':
    case 'listOf':
      return OBJECT_NAMES.enumOptions(collectionId, fieldId);
    case 'listShape':
      return OBJECT_NAMES.listShape(collectionId, fieldId);
    case 'range':
    case 'instantRange':
    case 'decimalRange':
      return OBJECT_NAMES.range(collectionId, fieldId);
    case 'together':
      return OBJECT_NAMES.together(collectionId, fieldId);
  }
}

/**
 * What `index: true` on the field builds in this slice (ADR 0100, 0182),
 * or undefined when it builds nothing: a field that is not localized, of a
 * type whose part names a method. Anything else with `index: true` is
 * refused by name where the tables are built.
 */
function indexMethodOf(field: FieldDefinition): IndexMethod | undefined {
  if (field.index !== true || field.localized === true) return undefined;
  return withDataPart(field, (part, one) => part.indexMethod(one));
}

function isIndexable(field: FieldDefinition): boolean {
  return indexMethodOf(field) !== undefined;
}

function storageOf(collectionId: string, name: string, field: FieldDefinition): FieldStorage {
  const column = columnName(name);
  const stored = withDataPart(field, (part, one) => ({
    columnType: part.columnType(one),
    collation: part.collation,
    checks: part.checks(one, column),
    members: part.members?.list ?? [],
  }));
  // The further columns of the field, from the part of its type: each
  // under the key of the field and its suffix, so that it follows a rename
  // of the field (ADR 0156).
  const furtherColumns: StorageColumn[] = [];
  const suffixOf = new Map<string, ColumnSuffix>();
  for (const member of stored.members) {
    if (member.suffix === null) continue;
    const name = furtherColumnName(column, member.suffix);
    suffixOf.set(name, member.suffix);
    furtherColumns.push({
      key: furtherColumnKey(field.id, member.suffix),
      name,
      type: member.columnType,
      isNullable: true,
      default: null,
      collation: member.collation,
    });
  }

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
  const method = indexMethodOf(field);
  if (method === 'gin') {
    // One index over the list itself: it answers what a filter asks of the
    // elements, and orders nothing (ADR 0182).
    indexes.push({
      name: OBJECT_NAMES.gin(collectionId, field.id),
      isUnique: false,
      columns: [column],
      order: 'ascending',
      method: 'gin',
    });
  } else if (method === 'btree') {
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
    columns: [
      {
        key: field.id,
        name: column,
        type: stored.columnType,
        isNullable: true,
        default: null,
        collation: stored.collation,
      },
      ...furtherColumns,
    ],
    constraints: stored.checks.map((check) => ({
      kind: 'check',
      name: checkName(collectionId, field.id, check, suffixOf),
      check,
    })),
    indexes,
  };
}

/** An index of a `unique` or of an entry of `indexes` of a collection, and whether a private field is in it. */
interface CompositeStorage {
  readonly index: StorageIndex;
  readonly hasPrivateField: boolean;
}

/**
 * The indexes of `unique` and `indexes` of a collection (ADR 0157). The
 * validator has refused what is not allowed; an entry that names a field
 * the collection does not have, or a localized one, is left out here and
 * never guessed at.
 *
 * - A `unique` is a unique index over the columns in the order of the
 *   sorted field ids: its identity is the set of its fields.
 * - An index is the columns in the order written and then the id,
 *   ascending: one index, as for a system time. The descending pair of
 *   `index: true` is not built (open question 50).
 */
function compositesOf(
  definition: CollectionDefinition,
  notSupported: (path: string, message: string) => void,
): CompositeStorage[] {
  const built: CompositeStorage[] = [];
  const resolve = (names: readonly string[]) => {
    const found = names.map((name) => ({ name, field: definition.fields[name] }));
    return found.every(
      (one): one is { name: string; field: FieldDefinition } =>
        one.field !== undefined && one.field.localized !== true,
    )
      ? found
      : undefined;
  };

  for (const entry of definition.unique ?? []) {
    const fields = resolve(entry.fields);
    if (fields === undefined) continue;
    const ids = compositeOrder(
      'key',
      fields.map((one) => one.field.id),
    );
    built.push({
      index: {
        name: OBJECT_NAMES.compositeUnique(definition.id, ids),
        isUnique: true,
        columns: ids.map((id) =>
          columnName(fields.find((one) => one.field.id === id)?.name ?? ''),
        ),
        order: 'ascending',
      },
      hasPrivateField: fields.some((one) => one.field.private === true),
    });
  }

  (definition.indexes ?? []).forEach((entry, index) => {
    const fields = resolve(entry.fields);
    if (fields === undefined) return;
    const unserved = fields.find(
      // Only an order takes part in an index of a collection (ADR 0157, 0182).
      (one) => withDataPart(one.field, (part, field) => part.indexMethod(field)) !== 'btree',
    );
    if (unserved !== undefined) {
      notSupported(
        `indexes[${index}].fields`,
        `An index over a field of type "${unserved.field.type}" ("${unserved.name}") cannot be migrated yet: it needs one collation per locale. Leave the field out until the migration engine supports it.`,
      );
      return;
    }
    built.push({
      index: {
        name: OBJECT_NAMES.compositeIndex(
          definition.id,
          fields.map((one) => one.field.id),
        ),
        isUnique: false,
        columns: [...fields.map((one) => columnName(one.name)), 'id'],
        order: 'ascending',
      },
      hasPrivateField: fields.some((one) => one.field.private === true),
    });
  });
  return built;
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
    columns: [...systemColumns, ...visible.flatMap((field) => field.columns)].sort(compareColumns),
    constraints: [...systemConstraints, ...visible.flatMap((field) => field.constraints)].sort(
      (left, right) => compareText(left.name, right.name),
    ),
    indexes: [...systemIndexes, ...visible.flatMap((field) => field.indexes)].sort((left, right) =>
      compareText(left.name, right.name),
    ),
    grants: schema === 'published' ? [ADMIN_GRANT, DELIVERY_GRANT] : [ADMIN_GRANT],
  };
}

/**
 * The view of `published` over a table of `content` (ADR 0187): the
 * system columns named above and every column of every field that is not
 * private, in the order of the table. A private field gives no column, as
 * it gives none to a table of `published`.
 */
function viewOf(
  table: StorageTable,
  system: readonly string[],
  fields: readonly FieldStorage[],
): StorageView {
  const visible = new Set(
    fields
      .filter((field) => !field.isPrivate)
      .flatMap((field) => field.columns.map((column) => column.key)),
  );
  return {
    key: table.key,
    schema: 'published',
    name: table.name,
    table: table.name,
    columns: table.columns
      .filter((column) => system.includes(column.name) || visible.has(column.key))
      .map((column) => ({ key: column.key, name: column.name })),
    grants: [VIEW_GRANT],
  };
}

/** What a collection puts into the database. */
interface CollectionStorage {
  readonly tables: StorageTable[];
  readonly views: StorageView[];
}

function storageOfCollection(
  definition: CollectionDefinition,
  problems: ConfigProblem[],
): CollectionStorage {
  const notSupported = (path: string, message: string): void => {
    problems.push({
      collection: definition.name,
      path,
      code: ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
      message,
    });
  };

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
    const notStorable = withDataPart(field, (part, one) => part.notStorable(one));
    if (notStorable !== undefined) {
      notSupported(`fields.${name}.${notStorable.option}`, notStorable.message);
    }
    fields.push(storageOf(definition.id, name, field));
  }

  const composites = compositesOf(definition, notSupported);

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

  // A collection without drafts has no publish (ADR 0185): one table, in
  // "content", without the columns that record a published state, and no
  // table in "published". One that is delivered has views there, below.
  const schemas: readonly StorageSchema[] = definition.drafts
    ? ['content', 'published']
    : ['content'];
  const tables: StorageTable[] = [];
  for (const schema of schemas) {
    const systemColumns =
      schema === 'published'
        ? [...WORKING_COLUMNS, ...PUBLISHED_COLUMNS]
        : definition.drafts
          ? [...WORKING_COLUMNS, ...PUBLISHED_STATE_COLUMNS]
          : WORKING_COLUMNS;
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
    // A constraint over several fields holds in each schema on its own; an
    // index is where all its columns are, so one over a private field is
    // in "content" only (ADR 0157).
    const compositeIndexes = composites
      .filter((composite) => schema === 'content' || !composite.hasPrivateField)
      .map((composite) => composite.index);
    tables.push(
      table(
        definition.id,
        schema,
        main,
        systemColumns,
        [mainKey],
        [...systemIndexes, ...compositeIndexes],
        shared,
      ),
    );
    // The locale table exists when the collection has a localized field, in
    // every schema the collection has a table in, also when every localized
    // field is private.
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

  // A collection without drafts that is delivered (ADR 0186): a view of
  // "published" over each of its tables. The view of locales is there only
  // when a localized field is public: one that would return nothing but
  // which locales a document has rows in is not made (ADR 0187).
  const views: StorageView[] = [];
  if (!definition.drafts && reachesPublished(definition)) {
    for (const built of tables) {
      const ofLocales = isLocaleTable(built);
      if (ofLocales && localized.every((field) => field.isPrivate)) continue;
      views.push(
        viewOf(
          built,
          VIEW_SYSTEM_COLUMNS[ofLocales ? 'locales' : 'main'],
          ofLocales ? localized : shared,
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
  return { tables, views };
}

/**
 * Builds the storage model of a set of definitions (plan repository, ADR 0052, 0053).
 *
 * The definitions must have passed the value check. What the migration
 * engine cannot express yet is reported as a problem that names it, never
 * approximated or ignored: an index on a localized field or on text, and
 * the options search, versions and branchable.
 *
 * The function reads no file and no database.
 */
export function buildStorageModel(
  collections: readonly CollectionDefinition[],
): StorageModelResult {
  const problems: ConfigProblem[] = [];
  const built = collections.map((definition) => storageOfCollection(definition, problems));
  if (problems.length > 0) return { problems, model: undefined };

  const tables = built.flatMap((one) => one.tables);
  tables.sort(
    (left, right) => compareText(left.schema, right.schema) || compareText(left.name, right.name),
  );
  // A model without a view has no "views" at all: it is word for word what
  // it was before there were views, and so is its hash (ADR 0188).
  const views = built.flatMap((one) => one.views);
  views.sort((left, right) => compareText(left.name, right.name));
  return {
    problems,
    model: { modelVersion: 1, tables, ...(views.length === 0 ? {} : { views }) },
  };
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
        check.rule === 'together'
          ? { rule: check.rule, columns: [...check.columns] }
          : check.rule === 'maxLength'
          ? { rule: check.rule, column: check.column, max: check.max }
          : check.rule === 'oneOf' || check.rule === 'listOf'
            ? { rule: check.rule, column: check.column, values: [...check.values] }
            : check.rule === 'range'
              ? {
                  rule: check.rule,
                  column: check.column,
                  ...(check.min === undefined ? {} : { min: check.min }),
                  ...(check.max === undefined ? {} : { max: check.max }),
                }
              : check.rule === 'instantRange' || check.rule === 'decimalRange'
                ? {
                    rule: check.rule,
                    column: check.column,
                    ...(check.min === undefined ? {} : { min: check.min }),
                    ...(check.max === undefined ? {} : { max: check.max }),
                  }
                : { rule: check.rule, column: check.column };
      return { kind: constraint.kind, name: constraint.name, check: rule };
    }
  }
}

/**
 * A model with its keys in one fixed order, and nothing in it but what a
 * model has.
 *
 * **How the model grows (ADR 0156):** a member added to the model after
 * the ones written here is left out of this form when it is empty (a list
 * without entries, or the value a model without the feature has). A model
 * that does not use the new thing then has the hash it had, and no
 * snapshot or migration of any installation changes. The members below
 * are written as they are, also when empty. A model read from a snapshot file has the key order of that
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
        // Only where it is said: a B-tree index is written as it always was.
        ...(index.method === undefined ? {} : { method: index.method }),
      })),
      grants: entry.grants.map((grant) => ({
        role: grant.role,
        privileges: [...grant.privileges],
      })),
    })),
    // Only where there is one (ADR 0156, 0188): a model without a view is written as it always was.
    ...(model.views === undefined || model.views.length === 0
      ? {}
      : {
          views: model.views.map((view) => ({
            key: view.key,
            schema: view.schema,
            name: view.name,
            table: view.table,
            columns: view.columns.map((column) => ({ key: column.key, name: column.name })),
            grants: view.grants.map(
              (grant): StorageViewGrant => ({ role: grant.role, privileges: ['select'] }),
            ),
          })),
        }),
  };
}
