import { sql } from 'kysely';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { DatabaseHandle } from '../database.ts';
import { localeTableName, mainTableName } from '../migrations/database-names.ts';
import {
  buildStorageModel,
  collectionIdOf,
  isLocaleTable,
  type StorageTable,
} from '../migrations/storage-model.ts';
import { columnsOfField, readColumn, WORKING } from '../writes/written-document.ts';

/**
 * The schema of the published snapshot (plan repository, ADR 0026).
 *
 * **This directory is the only code in which the admin connection touches
 * `published`** (ADR 0073, 0086), and a lint rule holds that. It inserts
 * into it, and deletes from it; it selects nothing from it, and
 * `publish-statements.test.ts` walks every statement below to show that.
 */
const PUBLISHED = 'published';

/** The two tables of a collection in `published`, as the storage model has them. */
interface PublishedTables {
  readonly main: StorageTable;
  /** Absent when the collection has no localized field. */
  readonly locales: StorageTable | undefined;
}

/**
 * The tables a publish writes, **from the storage model of `published`**
 * (ADR 0086). Their columns are the list that is copied: a private field
 * has no column there, so nothing can copy it, even by mistake.
 */
export function publishedTables(collection: CollectionDefinition): PublishedTables {
  if (!collection.drafts) {
    throw new TypeError('Only a collection with drafts is published and unpublished.');
  }
  const { model } = buildStorageModel([collection]);
  const tables = (model?.tables ?? []).filter(
    (table) => table.schema === PUBLISHED && collectionIdOf(table) === collection.id,
  );
  const main = tables.find((table) => !isLocaleTable(table));
  if (main === undefined) throw new TypeError('The collection has no table in "published".');
  return { main, locales: tables.find((table) => isLocaleTable(table)) };
}

/**
 * Locks the working row and reads it: the version, and every field that is
 * not localized. Everything else a publish does comes after this lock, so
 * a save cannot land in the middle of it (ADR 0085).
 */
export function lockWorkingRow(
  transaction: DatabaseHandle,
  collection: CollectionDefinition,
  id: string,
) {
  return transaction
    .withSchema(WORKING)
    .selectFrom(mainTableName(collection.name))
    .select((expression) => [
      expression.ref('_version').as('_version'),
      ...Object.entries(collection.fields)
        .filter(([, field]) => field.localized !== true)
        .flatMap(([name, field]) => columnsOfField(name, field))
        .map((column) => readColumn(expression, column)),
    ])
    .where('id', '=', id)
    .forUpdate();
}

/** The rows of the document in the working locale table, in the locales of the project. */
export function selectWorkingLocales(
  transaction: DatabaseHandle,
  collection: CollectionDefinition,
  id: string,
  locales: readonly string[],
) {
  return transaction
    .withSchema(WORKING)
    .selectFrom(localeTableName(collection.name))
    .select((expression) => [
      expression.ref('_locale').as('_locale'),
      ...Object.entries(collection.fields)
        .filter(([, field]) => field.localized === true)
        .flatMap(([name, field]) => columnsOfField(name, field))
        .map((column) => readColumn(expression, column)),
    ])
    .where('_document_id', '=', id)
    .where('_locale', 'in', locales);
}

/**
 * Takes the lock under which a publish and an unpublish write a table of
 * `published` (ADR 0090): `SHARE ROW EXCLUSIVE`, which conflicts with
 * itself and with every write, and with no read. Publishes and unpublishes
 * of one collection so run one after the other.
 *
 * Without it two publishes that each take a unique value the other still
 * has published wait for each other: each deleted its old row first, and
 * an insert of a key that an open transaction deleted waits for it.
 *
 * The caller takes it on the main table and then on the table of the
 * locales, always in that order, after the lock on the working row.
 */
export function lockPublishedTable(table: StorageTable) {
  if (table.schema !== PUBLISHED) throw new TypeError('Not a table of "published".');
  return sql`lock table ${sql.id(PUBLISHED, table.name)} in share row exclusive mode`;
}

/** The tables of a collection in `published`, in the order in which they are locked. */
export function inLockOrder(tables: PublishedTables): StorageTable[] {
  return tables.locales === undefined ? [tables.main] : [tables.main, tables.locales];
}

/**
 * Removes the document from `published`. The rows of its locales go with
 * the main row: the foreign key deletes them (ADR 0053).
 */
export function deletePublished(
  transaction: DatabaseHandle,
  collection: CollectionDefinition,
  id: string,
) {
  return transaction
    .withSchema(PUBLISHED)
    .deleteFrom(mainTableName(collection.name))
    .where('id', '=', id);
}

/**
 * Copies the main row into `published`, inside the database: no value
 * passes through this process. The columns are those of the published
 * table, one by one.
 */
export function insertPublishedMain(
  transaction: DatabaseHandle,
  collection: CollectionDefinition,
  tables: PublishedTables,
  id: string,
  actor: string | null,
) {
  const columns = tables.main.columns.map((column) => column.name);
  const name = mainTableName(collection.name);
  return transaction
    .withSchema(PUBLISHED)
    .insertInto(name)
    .columns(columns)
    .expression(
      transaction
        .withSchema(WORKING)
        .selectFrom(name)
        .select((expression) =>
          columns.map((column) => {
            switch (column) {
              case '_published_at':
                return sql`pg_catalog.now()`.as(column);
              case '_published_by':
                return sql`CAST(${actor} AS uuid)`.as(column);
              case '_published_version':
                return expression.ref('_version').as(column);
              default:
                return expression.ref(column).as(column);
            }
          }),
        )
        .where('id', '=', id),
    );
}

/** Copies the row of one locale into `published`, the same way. */
export function insertPublishedLocale(
  transaction: DatabaseHandle,
  collection: CollectionDefinition,
  locales: StorageTable,
  id: string,
  locale: string,
) {
  const columns = locales.columns.map((column) => column.name);
  const name = localeTableName(collection.name);
  return transaction
    .withSchema(PUBLISHED)
    .insertInto(name)
    .columns(columns)
    .expression(
      transaction
        .withSchema(WORKING)
        .selectFrom(name)
        .select((expression) => columns.map((column) => expression.ref(column).as(column)))
        .where('_document_id', '=', id)
        .where('_locale', '=', locale),
    );
}

/**
 * Records on the working row what is published (ADR 0084): the version
 * that was just copied and the time, or nothing after an unpublish. It
 * changes neither `_version` nor `_updated_at`: a publish is not a save.
 */
export function recordPublished(
  transaction: DatabaseHandle,
  collection: CollectionDefinition,
  id: string,
  isPublished: boolean,
) {
  return transaction
    .withSchema(WORKING)
    .updateTable(mainTableName(collection.name))
    .set((expression) =>
      isPublished
        ? { _published_version: expression.ref('_version'), _published_at: sql`pg_catalog.now()` }
        : { _published_version: null, _published_at: null },
    )
    .where('id', '=', id);
}

/**
 * The order in which the rows of the locales are written: by locale code,
 * in code units, whatever the order of the project's list in a context.
 * Every publish then writes in the same order in every process.
 *
 * The order alone rules no deadlock out; the lock on the tables of
 * `published` does (`lockPublishedTable`).
 */
export function publishOrder(locales: readonly string[]): string[] {
  return [...locales].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
