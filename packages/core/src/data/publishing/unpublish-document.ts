import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { notFound } from '../document-values.ts';
import { type ReadDocument, readDocument } from '../reads/read-documents.ts';
import type { WorkingContext } from '../request-context.ts';
import { UUID_AS_SENT } from '../uuid.ts';
import { writeFailed } from '../writes/write-failures.ts';
import {
  deletePublished,
  inLockOrder,
  lockPublishedTable,
  lockWorkingRow,
  publishedTables,
  recordPublished,
} from './publish-statements.ts';
import { withoutDrafts } from './without-drafts.ts';

/**
 * Unpublishes a document: removes it from the published snapshot, in one
 * transaction (plan repository, ADR 0085). The main row and every row of
 * its locales go; the working state stays as it is, and its version too.
 *
 * Security-critical, like `publishDocument`: the admin connection only,
 * behind the same locks, in the same order (ADR 0090), and nothing is
 * selected from `published`.
 *
 * It takes no version: withdrawing a page does not fail because the draft
 * changed. Unpublishing what is not published succeeds and changes nothing.
 *
 * @returns the document as a read of the working state returns it, in the locale of the context
 * @throws CmsError `VALIDATION_FAILED` when the collection has no drafts (rule `noDrafts`); nothing is asked of the database
 * @throws CmsError `NOT_FOUND` when there is no document with that id
 * @throws CmsError `DB_QUERY_FAILED` when the database fails; nothing is changed
 */
export async function unpublishDocument<Collection extends CollectionDefinition>(
  context: WorkingContext,
  collection: Collection,
  target: unknown,
): Promise<ReadDocument<Collection, 'working'>> {
  // Before anything of the request is read, and before any SQL (ADR 0185).
  if (!collection.drafts) throw withoutDrafts(collection);
  const tables = publishedTables(collection);
  const id = target;
  if (typeof id !== 'string' || !UUID_AS_SENT.test(id)) throw notFound(collection);

  try {
    await context.database.transaction().execute(async (transaction) => {
      const row = await lockWorkingRow(transaction, collection, id).executeTakeFirst();
      if (row === undefined) throw notFound(collection);
      for (const table of inLockOrder(tables)) {
        await lockPublishedTable(table).execute(transaction);
      }
      await deletePublished(transaction, collection, id).execute();
      await recordPublished(transaction, collection, id, false).execute();
    });
  } catch (error) {
    throw writeFailed(collection, context.defaultLocale, error);
  }
  return readDocument(context, collection, id);
}
