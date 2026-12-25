import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { notFound, stored, storedAs, versionConflict } from '../document-values.ts';
import { type ReadDocument, readDocument } from '../reads/read-documents.ts';
import type { WorkingContext } from '../request-context.ts';
import { UUID_AS_SENT } from '../uuid.ts';
import type { WriteProblem } from '../writes/check-write.ts';
import { type DocumentVersion, versionProblem } from '../writes/document-version.ts';
import { writeFailed } from '../writes/write-failures.ts';
import { checkPublish, type StoredRow } from './check-publish.ts';
import { withoutDrafts } from './without-drafts.ts';
import {
  deletePublished,
  insertPublishedLocale,
  insertPublishedMain,
  inLockOrder,
  lockPublishedTable,
  lockWorkingRow,
  publishOrder,
  publishedTables,
  recordPublished,
  selectWorkingLocales,
} from './publish-statements.ts';

/**
 * Publishes a document: copies its working state into the published
 * snapshot, in one transaction (plan repository, ADR 0019, 0023, 0083 to
 * 0086).
 *
 * Security-critical. What it keeps:
 * - it runs on the admin connection only: it takes a working context, and
 *   the delivery role can write nothing (ADR 0046, 0073);
 * - it publishes exactly the version the caller names, and locks the
 *   working row first, so a save cannot land in the middle (ADR 0085);
 * - it then locks the tables of the collection in `published`, the main
 *   one and the one of the locales, so publishes of one collection run one
 *   after the other and cannot wait for each other (ADR 0090);
 * - it publishes the whole document: the default locale and every other
 *   that holds a value. One that holds none is removed from `published`
 *   if it was there, which deletes public content, on purpose (ADR 0083);
 * - what is stored is checked against every rule of its field before
 *   anything is written, and every problem is reported (ADR 0086);
 * - it copies the columns the storage model of `published` has, so a
 *   private field cannot be copied; and it selects nothing from
 *   `published`: uniqueness is the unique index there;
 * - it is not a save: `_version` and `_updated_at` stay as they are.
 *
 * @returns the document as a read of the working state returns it, in the locale of the context
 * @throws CmsError `VALIDATION_FAILED` when the version is none, or the document may not be published as it is, or the collection has no drafts (rule `noDrafts`); nothing is written
 * @throws CmsError `NOT_FOUND` when there is no document with that id
 * @throws CmsError `VERSION_CONFLICT` when the document has another version; the details hold it
 * @throws CmsError `UNIQUE_VIOLATION` when a published document already has a unique value; nothing is written
 * @throws CmsError `DB_TRANSACTION_ABORTED` when the database ended the transaction for a deadlock; nothing is written, and the publish may be sent again
 * @throws CmsError `DB_QUERY_FAILED` when the database fails in any other way; nothing is written
 */
export async function publishDocument<Collection extends CollectionDefinition>(
  context: WorkingContext,
  collection: Collection,
  target: DocumentVersion,
): Promise<ReadDocument<Collection, 'working'>> {
  // Before anything of the request is read, and before any SQL (ADR 0185).
  if (!collection.drafts) throw withoutDrafts(collection);
  const tables = publishedTables(collection);

  // What arrives here came from a request, whatever the types say.
  const id: unknown = target.id;
  const version: unknown = target.version;
  const unversioned = versionProblem(version, 'A publish');
  if (unversioned !== undefined) throw publishRefused(collection, [unversioned]);
  if (typeof id !== 'string' || !UUID_AS_SENT.test(id)) throw notFound(collection);
  const actor = context.actor.kind === 'user' ? context.actor.id : null;

  try {
    await context.database.transaction().execute(async (transaction) => {
      // First, and before anything is read: the lock (ADR 0085).
      const row = await lockWorkingRow(transaction, collection, id).executeTakeFirst();
      if (row === undefined) throw notFound(collection);
      if (row['_version'] !== version) {
        throw versionConflict(collection, row['_version']);
      }

      const localized = new Map<string, StoredRow>();
      if (tables.locales !== undefined) {
        const rows = await selectWorkingLocales(
          transaction,
          collection,
          id,
          context.locales,
        ).execute();
        for (const { _locale: locale, ...values } of rows) {
          localized.set(storedAs('text', locale) ?? '', textOf(values));
        }
      }
      const main = Object.fromEntries(
        Object.entries(row).filter(([column]) => column !== '_version'),
      );
      const checked = checkPublish({
        collection,
        locales: context.locales,
        defaultLocale: context.defaultLocale,
        main: textOf(main),
        localized,
      });
      if (checked.problems.length > 0) throw publishRefused(collection, checked.problems);

      // One publish of a collection at a time from here on (ADR 0090).
      for (const table of inLockOrder(tables)) {
        await lockPublishedTable(table).execute(transaction);
      }
      // The snapshot is replaced whole: a locale that is no longer being
      // published goes with the old rows.
      await deletePublished(transaction, collection, id).execute();
      await insertPublishedMain(transaction, collection, tables, id, actor).execute();
      if (tables.locales !== undefined) {
        for (const locale of publishOrder(checked.locales)) {
          try {
            await insertPublishedLocale(
              transaction,
              collection,
              tables.locales,
              id,
              locale,
            ).execute();
          } catch (error) {
            // Here the locale of a value that is taken is known.
            throw writeFailed(collection, locale, error);
          }
        }
      }
      await recordPublished(transaction, collection, id, true).execute();
    });
  } catch (error) {
    throw writeFailed(collection, context.defaultLocale, error);
  }
  return readDocument(context, collection, id);
}

function textOf(row: Readonly<Record<string, unknown>>): StoredRow {
  return Object.fromEntries(Object.entries(row).map(([column, value]) => [column, stored(value)]));
}

/** The error a refused publish fails with. Its details hold the problems, and no value. */
function publishRefused(
  collection: CollectionDefinition,
  problems: readonly WriteProblem[],
): CmsError {
  return new CmsError(
    ERROR_CODES.VALIDATION_FAILED,
    `A document of "${collection.name}" was not published: ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} with it.`,
    { details: { collection: collection.name, problems } },
  );
}
