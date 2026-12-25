import { ERROR_CODES, type ErrorCode } from '../../errors/error-codes.ts';
import { collectionIdOf, isFieldKey, isLocaleTable, type StorageColumn, type StorageConstraint, type StorageIndex, type StorageModel, type StorageSchema, type StorageTable, type StorageView } from './storage-model.ts';
import { compareText } from '../compare-text.ts';
import { fieldIdOf } from './database-names.ts';
import { checkColumns, decimalsOfCheck, type ColumnCarry, type ColumnCollation, type ColumnType } from './storage-column.ts';

// The difference between two storage models, as a list of operations
// (plan repository, ADR 0050). SQL is rendered from the operations and from
// nothing else.
//
// What cannot be expressed yet is a problem that names it. With a problem
// there are no operations: a migration is whole or it is not written.

/** One step of a migration. Tables are named as they are when the step runs. */
export type StorageOperation =
  | {
      readonly kind: 'renameTable';
      readonly schema: StorageSchema;
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly kind: 'renameColumn';
      readonly schema: StorageSchema;
      readonly table: string;
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly kind: 'dropConstraint';
      readonly schema: StorageSchema;
      readonly table: string;
      readonly name: string;
    }
  | { readonly kind: 'dropIndex'; readonly schema: StorageSchema; readonly name: string }
  | {
      readonly kind: 'dropColumn';
      readonly schema: StorageSchema;
      readonly table: string;
      readonly column: string;
      /** The retired id that allows the drop. */
      readonly retiredId: string;
    }
  | {
      readonly kind: 'dropTable';
      readonly schema: StorageSchema;
      readonly table: string;
      /** The retired ids that allow the drop: the collection, or every field of a locale table. */
      readonly retiredIds: readonly string[];
    }
  | { readonly kind: 'createTable'; readonly table: StorageTable }
  | {
      readonly kind: 'addColumn';
      readonly schema: StorageSchema;
      readonly table: string;
      readonly column: StorageColumn;
    }
  | {
      /**
       * The type of a column becomes another, where the part of a field
       * type says that no row can refuse it and no value changes
       * (ADR 0164). After the constraints of before are dropped and before
       * those of after are added.
       */
      readonly kind: 'changeColumnType';
      readonly schema: StorageSchema;
      readonly table: string;
      readonly column: string;
      readonly from: ColumnType;
      readonly to: ColumnType;
      /**
       * How each value is carried into the new type, where it changes its
       * shape (ADR 0183). Absent for a change that leaves every value as
       * it is, which needs no expression.
       */
      readonly using?: ColumnCarry;
      /**
       * The collation of the column, with `using` alone: PostgreSQL gives
       * a column whose type changes the collation of the new type unless
       * the statement names one.
       */
      readonly collation?: ColumnCollation;
    }
  | {
      readonly kind: 'addConstraint';
      readonly schema: StorageSchema;
      readonly table: string;
      readonly constraint: StorageConstraint;
      /**
       * For the limits of a decimal alone: the digits after the point of
       * their column as it is after this migration, with which the SQL
       * writes each limit (ADR 0165). Absent for every other constraint.
       */
      readonly decimals?: number;
    }
  | {
      readonly kind: 'createIndex';
      readonly schema: StorageSchema;
      readonly table: string;
      readonly index: StorageIndex;
    }
  | {
      /**
       * A view is dropped (ADR 0188), by the name it has before the
       * migration. Before every other step: PostgreSQL refuses some
       * changes of a column a view reads, and lets a rename pass with the
       * old name left in the view.
       */
      readonly kind: 'dropView';
      readonly schema: 'published';
      readonly name: string;
    }
  | {
      /** A view is created, with its grant (ADR 0187). After every other step. */
      readonly kind: 'createView';
      readonly view: StorageView;
    };

/**
 * What a migration makes public that was in the database before it and
 * was not public (ADR 0186, 0188). Tables, views and columns by the names
 * they have after the migration.
 */
export type MadePublic =
  | {
      /** A view is created over a table that existed: every row of it. */
      readonly kind: 'rows';
      readonly table: string;
      readonly view: string;
      readonly columns: readonly string[];
    }
  | {
      /** A column that was in the table and in no view is in a view now. */
      readonly kind: 'column';
      readonly table: string;
      readonly view: string;
      readonly column: string;
    };

/** Something between two models that no migration is written for. */
export interface MigrationProblem {
  readonly code: ErrorCode;
  /** The table or column it is about, as `schema.table` or `schema.table.column`. */
  readonly subject: string;
  readonly message: string;
}

export interface StorageDiff {
  readonly problems: MigrationProblem[];
  /** In the order in which they run. Empty when there are problems. */
  readonly operations: StorageOperation[];
  /**
   * What the operations make public that was there before and was not
   * public: the migration says each at its top, and so does the command
   * that writes it (ADR 0188). Empty when there are problems.
   */
  readonly madePublic: MadePublic[];
}

export interface DiffOptions {
  /**
   * The ids the schema lockfile holds as retired (ADR 0044). A column or a
   * table is dropped only for an id in this set: retiring is the one
   * confirmation of a destructive change.
   */
  readonly retired: ReadonlySet<string>;
  /**
   * Whether a column of the first type can become one of the second with
   * no row refusing and no stored value changing (ADR 0164). The parts of
   * the field types say it (`isSafeColumnTypeChange` of the registry of
   * the data layer); the answer depends on the two types alone. Without
   * it no change of a type is safe, and every one is refused.
   */
  readonly isSafeTypeChange?: (from: ColumnType, to: ColumnType) => boolean;
  /**
   * How a column of the first type becomes one of the second with every
   * value kept in another shape and no row refusing (ADR 0183), or
   * undefined. The parts of the field types say it
   * (`carriedColumnTypeChange`); the answer depends on the two types
   * alone. Such a change comes alone or with a rename: together with a
   * change of the values its rules name, of "localized" or of "private"
   * it is refused.
   */
  readonly carriedTypeChange?: (from: ColumnType, to: ColumnType) => ColumnCarry | undefined;
}

const tableId = (table: StorageTable): string => `${table.schema}:${table.key}`;

/** The columns a constraint is about. A constraint goes with its column when the column is dropped. */
function columnsOf(constraint: StorageConstraint): readonly string[] {
  return constraint.kind === 'check' ? checkColumns(constraint.check) : constraint.columns;
}

/** Models are plain JSON, written by one function, so their text compares them. */
const isSame = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** Where each field's column lives: `schema:fieldId` to the key of its table. */
function fieldLocations(model: StorageModel): Map<string, string> {
  const locations = new Map<string, string>();
  for (const table of model.tables) {
    for (const column of table.columns) {
      // Every column of a field is in the same table (ADR 0156).
      if (isFieldKey(column.key)) {
        locations.set(`${table.schema}:${fieldIdOf(column.key)}`, table.key);
      }
    }
  }
  return locations;
}

/** The model before, with tables and columns called what they are called after. */
function withNewNames(
  before: StorageModel,
  tableNames: ReadonlyMap<string, string>,
  columnNames: ReadonlyMap<string, ReadonlyMap<string, string>>,
): StorageTable[] {
  return before.tables.map((table) => {
    const renamed = columnNames.get(tableId(table)) ?? new Map<string, string>();
    const column = (name: string): string => renamed.get(name) ?? name;
    const columns = (names: readonly string[]): string[] => names.map(column);
    const otherTable = (name: string): string => tableNames.get(`${table.schema}:${name}`) ?? name;

    return {
      ...table,
      name: otherTable(table.name),
      columns: table.columns.map((entry) => ({ ...entry, name: column(entry.name) })),
      constraints: table.constraints.map((constraint): StorageConstraint => {
        switch (constraint.kind) {
          case 'check':
            return {
              ...constraint,
              check:
                constraint.check.rule === 'together'
                  ? { ...constraint.check, columns: columns(constraint.check.columns) }
                  : { ...constraint.check, column: column(constraint.check.column) },
            };
          case 'foreignKey':
            return {
              ...constraint,
              columns: columns(constraint.columns),
              referencedTable: otherTable(constraint.referencedTable),
            };
          case 'primaryKey':
          case 'unique':
            return { ...constraint, columns: columns(constraint.columns) };
        }
      }),
      indexes: table.indexes.map((index) => ({ ...index, columns: columns(index.columns) })),
    };
  });
}

/** The keys of the columns of each field of a table, in their order. */
function keysByField(table: StorageTable): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  for (const column of table.columns) {
    if (!isFieldKey(column.key)) continue;
    const fieldId = fieldIdOf(column.key);
    keys.set(fieldId, [...(keys.get(fieldId) ?? []), column.key].sort(compareText));
  }
  return keys;
}

/** The name of the first column of a field, which is the name of the field in the database. */
function nameOfField(table: StorageTable, fieldId: string): string {
  return table.columns.find((column) => column.key === fieldId)?.name ?? fieldId;
}

/** The first column of a field in a schema of a model, wherever its table. */
function columnOfField(
  model: StorageModel,
  schema: StorageSchema,
  fieldId: string,
): StorageColumn | undefined {
  for (const table of model.tables) {
    if (table.schema !== schema) continue;
    const column = table.columns.find((entry) => entry.key === fieldId);
    if (column !== undefined) return column;
  }
  return undefined;
}

/**
 * The values the rules of a table name for a column: the options of an
 * enum, whether the column holds one or a list of them. Sorted in the
 * model, so their text compares them.
 */
function valuesNamedFor(table: StorageTable, column: string): string {
  const values: string[][] = [];
  for (const constraint of table.constraints) {
    if (constraint.kind !== 'check') continue;
    const { check } = constraint;
    if ((check.rule === 'oneOf' || check.rule === 'listOf') && check.column === column) {
      values.push([...check.values]);
    }
  }
  return JSON.stringify(values);
}

/** Tables that reference another come after it when created, and before it when dropped. */
const hasForeignKey = (table: StorageTable): boolean =>
  table.constraints.some((constraint) => constraint.kind === 'foreignKey');

/**
 * The collections whose main table is in "content" in both models and in
 * "published" in one of them only: "drafts" changed (ADR 0185). A model
 * holds a table in "published" exactly for a collection with drafts.
 */
function draftsChanges(before: StorageModel, after: StorageModel): MigrationProblem[] {
  const mainTables = (model: StorageModel, schema: StorageSchema) =>
    new Map(
      model.tables
        .filter((table) => table.schema === schema && !isLocaleTable(table))
        .map((table) => [collectionIdOf(table), table]),
    );
  const publishedBefore = mainTables(before, 'published');
  const publishedAfter = mainTables(after, 'published');
  const contentBefore = mainTables(before, 'content');
  const problems: MigrationProblem[] = [];
  for (const [collectionId, table] of mainTables(after, 'content')) {
    if (!contentBefore.has(collectionId)) continue;
    const had = publishedBefore.has(collectionId);
    if (had === publishedAfter.has(collectionId)) continue;
    problems.push({
      code: ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
      subject: collectionId,
      message: had
        ? `The collection ${collectionId} ("${table.name}") had drafts and has none now. Each of its documents has a working state and may have a published one, and making one state of the two is a migration of data, which the migration engine does not write. Leave "drafts" as it was.`
        : `The collection ${collectionId} ("${table.name}") had no drafts and has them now. Which of its documents are published would have to be decided and copied, which is a migration of data the migration engine does not write. Leave "drafts" as it was.`,
    });
  }
  return problems;
}

/**
 * Computes the operations that turn one storage model into another
 * (plan repository, ADR 0050).
 *
 * Tables and columns are matched by key, so a rename is a rename. A column
 * or a table is dropped only when its id is retired. A field may own several
 * columns (ADR 0156): they are renamed and dropped together, and every
 * rename is written before any column is added, so that a new field may
 * take a name a rename freed. The type of a column changes only where
 * `isSafeTypeChange` says it may (ADR 0164). Refused, each with a problem:
 * every other change of a column's type, a change of the columns of a field, a field that moves between
 * the main and the locale table ("localized"), a field that becomes private
 * or stops being private, and a rename to a name that is in use. A
 * collection that got drafts or lost them is refused before all of these,
 * with that one problem and no other (ADR 0185).
 */
export function diffStorageModels(
  before: StorageModel,
  after: StorageModel,
  options: DiffOptions,
): StorageDiff {
  const problems: MigrationProblem[] = [];
  const notSupported = (subject: string, message: string): void => {
    problems.push({ code: ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED, subject, message });
  };

  const beforeById = new Map(before.tables.map((table) => [tableId(table), table]));
  const afterById = new Map(after.tables.map((table) => [tableId(table), table]));

  // --- A collection that got drafts, or lost them (ADR 0185) ---
  //
  // Said first and alone: everything else the two models differ in for such
  // a collection (a table of "published" that is gone, columns of the
  // published state, every field that seems to have changed "private")
  // follows from this one change, and would bury it.
  const changedDrafts = draftsChanges(before, after);
  if (changedDrafts.length > 0) return { problems: changedDrafts, operations: [], madePublic: [] };

  // --- Fields that changed in a way no migration is written for ---

  const locationsBefore = fieldLocations(before);
  const locationsAfter = fieldLocations(after);
  /** `schema:fieldId` of columns the loops below must leave alone: their problem is raised here. */
  const refused = new Set<string>();

  for (const [location, tableKey] of locationsBefore) {
    const [schema = '', fieldId = ''] = location.split(':');
    const keyAfter = locationsAfter.get(location);
    if (keyAfter !== undefined && keyAfter !== tableKey) {
      refused.add(location);
      if (schema === 'content') {
        notSupported(
          fieldId,
          `The field ${fieldId} changed "localized". Moving its values between the main table and the locale table is a data migration, which the migration engine does not write yet.`,
        );
      }
    }
  }
  for (const location of locationsBefore.keys()) {
    if (!location.startsWith('content:')) continue;
    const fieldId = location.slice('content:'.length);
    if (!locationsAfter.has(location)) continue;
    const wasPublic = locationsBefore.has(`published:${fieldId}`);
    const isPublic = locationsAfter.has(`published:${fieldId}`);
    if (wasPublic === isPublic) continue;
    refused.add(`published:${fieldId}`);
    notSupported(
      fieldId,
      isPublic
        ? `The field ${fieldId} is no longer private. Its column in "published" would be empty for every published document, and the migration engine does not fill it yet.`
        : `The field ${fieldId} became private. That drops its published values, and the migration engine does not write that yet.`,
    );
  }

  // A field whose values change their shape (ADR 0183) and that is refused
  // above: the two changes are two migrations, and the problem says so.
  for (const location of locationsBefore.keys()) {
    if (!location.startsWith('content:')) continue;
    const fieldId = location.slice('content:'.length);
    if (!refused.has(location) && !refused.has(`published:${fieldId}`)) continue;
    const earlier = columnOfField(before, 'content', fieldId);
    const later = columnOfField(after, 'content', fieldId);
    if (earlier === undefined || later === undefined || earlier.type === later.type) continue;
    if (options.carriedTypeChange?.(earlier.type, later.type) === undefined) continue;
    notSupported(
      fieldId,
      `The field ${fieldId} would also change the type of its column from ${earlier.type} to ${later.type} in this migration. That change is written alone or with a rename of the field, never with a change of "localized" or "private": they are two migrations.`,
    );
  }

  // --- Renames ---

  const renames: StorageOperation[] = [];
  /** `schema:oldName` to the new name. */
  const tableNames = new Map<string, string>();
  /** Table id to old column name to new column name. */
  const columnNames = new Map<string, Map<string, string>>();

  for (const table of after.tables) {
    const previous = beforeById.get(tableId(table));
    if (previous === undefined) continue;

    if (previous.name !== table.name) {
      const isTaken = before.tables.some(
        (other) => other.schema === table.schema && other.name === table.name,
      );
      if (isTaken) {
        notSupported(
          `${table.schema}.${previous.name}`,
          `The table "${previous.name}" would be renamed to "${table.name}", a name another table has before this migration. Do it in two migrations.`,
        );
      } else {
        tableNames.set(`${table.schema}:${previous.name}`, table.name);
        renames.push({
          kind: 'renameTable',
          schema: table.schema,
          from: previous.name,
          to: table.name,
        });
      }
    }
  }

  const columnRenames: StorageOperation[] = [];
  for (const table of after.tables) {
    const previous = beforeById.get(tableId(table));
    if (previous === undefined) continue;
    const previousByKey = new Map(previous.columns.map((column) => [column.key, column]));
    const renamed = new Map<string, string>();

    for (const column of table.columns) {
      const earlier = previousByKey.get(column.key);
      if (earlier === undefined || earlier.name === column.name) continue;
      if (previous.columns.some((other) => other.name === column.name)) {
        notSupported(
          `${table.schema}.${table.name}.${earlier.name}`,
          `The column "${earlier.name}" would be renamed to "${column.name}", a name another column has before this migration. Do it in two migrations.`,
        );
        continue;
      }
      renamed.set(earlier.name, column.name);
      columnRenames.push({
        kind: 'renameColumn',
        schema: table.schema,
        table: table.name,
        from: earlier.name,
        to: column.name,
      });
    }
    columnNames.set(tableId(table), renamed);
  }

  // From here on, "before" is called what it will be called after the renames.
  const renamedBefore = withNewNames(before, tableNames, columnNames);

  // --- Tables ---

  const dropConstraints: StorageOperation[] = [];
  const dropIndexes: StorageOperation[] = [];
  const dropColumns: StorageOperation[] = [];
  const changeTypes: StorageOperation[] = [];
  const dropTables: { readonly table: StorageTable; readonly operation: StorageOperation }[] = [];
  const createTables: StorageTable[] = [];
  const addColumns: StorageOperation[] = [];
  const addConstraints: StorageOperation[] = [];
  const createIndexes: StorageOperation[] = [];

  for (const previous of renamedBefore) {
    if (afterById.has(tableId(previous))) continue;

    const collectionId = collectionIdOf(previous);
    const fieldIds = [
      ...new Set(
        previous.columns
          .map((column) => column.key)
          .filter(isFieldKey)
          .map(fieldIdOf),
      ),
    ];
    const isCollectionRetired = options.retired.has(collectionId);
    const areFieldsRetired =
      isLocaleTable(previous) &&
      fieldIds.length > 0 &&
      fieldIds.every((fieldId) => options.retired.has(fieldId));

    if (!isCollectionRetired && !areFieldsRetired) {
      problems.push({
        code: ERROR_CODES.DB_MIGRATION_NOT_RETIRED,
        subject: `${previous.schema}.${previous.name}`,
        message: `The table "${previous.name}" would be dropped, and nothing that allows it is retired. A table is dropped only when its collection is retired with "skelacms schema lock --retire ${collectionId}", or, for a locale table, when each of its fields is.`,
      });
      continue;
    }
    dropTables.push({
      table: previous,
      operation: {
        kind: 'dropTable',
        schema: previous.schema,
        table: previous.name,
        retiredIds: isCollectionRetired ? [collectionId] : fieldIds,
      },
    });
  }

  for (const table of after.tables) {
    const previous = renamedBefore.find((candidate) => tableId(candidate) === tableId(table));
    if (previous === undefined) {
      createTables.push(table);
      continue;
    }
    const subject = `${table.schema}.${table.name}`;
    const at = { schema: table.schema, table: table.name } as const;
    const isRefused = (column: StorageColumn): boolean =>
      refused.has(`${table.schema}:${fieldIdOf(column.key)}`);

    // A field that is in the table before and after with another list of
    // columns changed its type (ADR 0156). Neither a column added to it nor
    // one dropped from it is written.
    const keysBefore = keysByField(previous);
    for (const [fieldId, keys] of keysByField(table)) {
      const earlier = keysBefore.get(fieldId);
      if (earlier === undefined || isSame(earlier, keys)) continue;
      if (refused.has(`${table.schema}:${fieldId}`)) continue;
      refused.add(`${table.schema}:${fieldId}`);
      if (table.schema === 'content') {
        notSupported(
          `${subject}.${nameOfField(table, fieldId)}`,
          `The field ${fieldId} would have other columns than it has (${earlier.length} before, ${keys.length} after). That is a change of its type, which is not supported yet.`,
        );
      }
    }

    // Columns.
    const columnsAfter = new Map(table.columns.map((column) => [column.key, column]));
    const columnsBefore = new Map(previous.columns.map((column) => [column.key, column]));
    const dropped = new Set<string>();

    for (const column of previous.columns) {
      const next = columnsAfter.get(column.key);
      if (next !== undefined) {
        if (isSame({ ...column, key: '' }, { ...next, key: '' })) continue;
        // Nothing but the type differs, and the type of the field says
        // that every stored value stays what it is.
        const isTypeAlone = isSame({ ...column, key: '', type: '' }, { ...next, key: '', type: '' });
        if (isTypeAlone && options.isSafeTypeChange?.(column.type, next.type) === true) {
          if (!isRefused(column)) {
            changeTypes.push({
              kind: 'changeColumnType',
              ...at,
              column: next.name,
              from: column.type,
              to: next.type,
            });
          }
          continue;
        }
        // Nothing but the type differs, and the type of the field says
        // how every value is carried into the new shape (ADR 0183).
        const carry = isTypeAlone
          ? options.carriedTypeChange?.(column.type, next.type)
          : undefined;
        if (carry !== undefined) {
          if (isRefused(column)) continue;
          if (valuesNamedFor(previous, column.name) !== valuesNamedFor(table, next.name)) {
            // The rows are held to the values as they are after, by a rule
            // on the column as it is after; the query for the rows that
            // break it would be run after the rollback, on the column as
            // it was before, and fail (ADR 0159, 0183).
            notSupported(
              `${subject}.${column.name}`,
              `The column "${column.name}" would change its type from ${column.type} to ${next.type} in the same migration that changes its options. Do it in two migrations: one changes "multiple" and nothing else of the field but its name, the other changes the options.`,
            );
            continue;
          }
          changeTypes.push({
            kind: 'changeColumnType',
            ...at,
            column: next.name,
            from: column.type,
            to: next.type,
            using: carry,
            ...(next.collation === null ? {} : { collation: next.collation }),
          });
          continue;
        }
        notSupported(
          `${subject}.${column.name}`,
          column.type === next.type
            ? `The column "${column.name}" changed in a way the migration engine does not write yet.`
            : `The column "${column.name}" would change its type from ${column.type} to ${next.type}. No field type says that this change keeps every stored value as it is, so no migration is written for it.`,
        );
        continue;
      }
      if (isRefused(column)) continue;
      // Retiring is by field: every column of a retired field goes, in this one migration.
      const fieldId = fieldIdOf(column.key);
      if (!options.retired.has(fieldId)) {
        problems.push({
          code: ERROR_CODES.DB_MIGRATION_NOT_RETIRED,
          subject: `${subject}.${column.name}`,
          message: `The column "${column.name}" would be dropped, and its field ${fieldId} is not retired. A column is dropped only for a field retired with "skelacms schema lock --retire ${fieldId}".`,
        });
        continue;
      }
      dropped.add(column.name);
      dropColumns.push({ kind: 'dropColumn', ...at, column: column.name, retiredId: fieldId });
    }
    for (const column of table.columns) {
      if (columnsBefore.has(column.key) || isRefused(column)) continue;
      addColumns.push({ kind: 'addColumn', ...at, column });
    }

    // Constraints. PostgreSQL drops a constraint with the column it is about.
    const constraintsAfter = new Map(table.constraints.map((entry) => [entry.name, entry]));
    for (const constraint of previous.constraints) {
      const next = constraintsAfter.get(constraint.name);
      if (next !== undefined && isSame(constraint, next)) {
        constraintsAfter.delete(constraint.name);
        continue;
      }
      if (columnsOf(constraint).some((column) => dropped.has(column))) continue;
      dropConstraints.push({ kind: 'dropConstraint', ...at, name: constraint.name });
    }
    for (const constraint of constraintsAfter.values()) {
      const decimals =
        constraint.kind === 'check' ? decimalsOfCheck(table.columns, constraint.check) : undefined;
      addConstraints.push({
        kind: 'addConstraint',
        ...at,
        constraint,
        ...(decimals === undefined ? {} : { decimals }),
      });
    }

    // Indexes. PostgreSQL drops an index with a column it covers.
    const indexesAfter = new Map(table.indexes.map((entry) => [entry.name, entry]));
    for (const index of previous.indexes) {
      const next = indexesAfter.get(index.name);
      if (next !== undefined && isSame(index, next)) {
        indexesAfter.delete(index.name);
        continue;
      }
      if (index.columns.some((column) => dropped.has(column))) continue;
      dropIndexes.push({ kind: 'dropIndex', schema: table.schema, name: index.name });
    }
    for (const index of indexesAfter.values()) {
      createIndexes.push({ kind: 'createIndex', ...at, index });
    }

    if (!isSame(previous.grants, table.grants)) {
      notSupported(
        subject,
        `The grants of the table "${table.name}" changed, which the migration engine does not write yet.`,
      );
    }
  }

  // --- Views (ADR 0188) ---
  //
  // A view is never altered: it is dropped, and it is created. It is made
  // again when its entry changed, and when the migration renames its table
  // or adds, drops, renames or retypes any column of that table, also one
  // the view does not read. That is one rule for every change of a column:
  // PostgreSQL refuses some of them under a view, and lets a rename pass
  // with the old name left in what the view returns.
  const touched = new Set<string>();
  for (const operation of [
    ...renames,
    ...columnRenames,
    ...dropColumns,
    ...changeTypes,
    ...addColumns,
  ]) {
    if (operation.kind === 'renameTable') {
      if (operation.schema === 'content') touched.add(operation.to);
    } else if (
      (operation.kind === 'renameColumn' ||
        operation.kind === 'dropColumn' ||
        operation.kind === 'changeColumnType' ||
        operation.kind === 'addColumn') &&
      operation.schema === 'content'
    ) {
      touched.add(operation.table);
    }
  }
  const viewsBefore = new Map((before.views ?? []).map((view) => [view.key, view]));
  const viewsAfter = new Map((after.views ?? []).map((view) => [view.key, view]));
  const contentTable = (model: StorageModel, key: string): StorageTable | undefined =>
    model.tables.find((table) => table.schema === 'content' && table.key === key);
  const dropViews: StorageOperation[] = [];
  const createViews: StorageOperation[] = [];
  const madePublic: MadePublic[] = [];

  for (const view of viewsBefore.values()) {
    const next = viewsAfter.get(view.key);
    if (next === undefined || !isSame(view, next) || touched.has(next.table)) {
      dropViews.push({ kind: 'dropView', schema: view.schema, name: view.name });
    }
  }
  for (const view of viewsAfter.values()) {
    const subject = `${view.schema}.${view.name}`;
    // A view reads columns of one table of the model, under their names.
    // The builder of the model writes nothing else; a model that says
    // otherwise is refused here and never becomes SQL.
    const table = contentTable(after, view.key);
    const isOfItsTable =
      table?.name === view.table &&
      view.columns.length > 0 &&
      view.columns.every((column) =>
        table.columns.some((own) => own.key === column.key && own.name === column.name),
      );
    if (!isOfItsTable) {
      notSupported(
        subject,
        `The view "${view.name}" does not read columns of the table of its collection in "content", under their names. This is a fault of the migration engine; please report it.`,
      );
      continue;
    }
    const previous = viewsBefore.get(view.key);
    if (previous !== undefined && isSame(previous, view) && !touched.has(view.table)) continue;
    createViews.push({ kind: 'createView', view });

    // What was in the database before and becomes public now.
    const tableBefore = contentTable(before, view.key);
    if (tableBefore === undefined) continue;
    const at = { table: `content.${view.table}`, view: subject };
    if (previous === undefined) {
      madePublic.push({ kind: 'rows', ...at, columns: view.columns.map((column) => column.name) });
      continue;
    }
    for (const column of view.columns) {
      const wasPublic = previous.columns.some((earlier) => earlier.key === column.key);
      const wasThere = tableBefore.columns.some((earlier) => earlier.key === column.key);
      if (!wasPublic && wasThere) madePublic.push({ kind: 'column', ...at, column: column.name });
    }
  }

  if (problems.length > 0) return { problems, operations: [], madePublic: [] };

  const byDependency = (left: StorageTable, right: StorageTable): number =>
    Number(hasForeignKey(left)) - Number(hasForeignKey(right)) ||
    compareText(left.schema, right.schema) ||
    compareText(left.name, right.name);

  return {
    problems,
    madePublic,
    operations: [
      // Every drop of a view, before anything else.
      ...dropViews,
      ...renames,
      ...columnRenames,
      ...dropConstraints,
      ...dropIndexes,
      ...dropColumns,
      ...dropTables
        .sort((left, right) => byDependency(right.table, left.table))
        .map((entry) => entry.operation),
      ...changeTypes,
      ...createTables
        .sort(byDependency)
        .map((table): StorageOperation => ({ kind: 'createTable', table })),
      ...addColumns,
      ...addConstraints,
      ...createIndexes,
      // Every view, after everything else.
      ...createViews,
    ],
  };
}
