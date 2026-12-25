import { UUID_AS_SENT } from '../uuid.ts';
import { sql } from 'kysely';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { runBeforeWrite } from '../hooks/before-write.ts';
import type { BeforeWriteHook } from '../hooks/hook.ts';
import { localeTableName, mainTableName } from '../migrations/database-names.ts';
import { notFound, versionConflict } from '../document-values.ts';
import type { WorkingContext } from '../request-context.ts';
import {
  checkWrite,
  hasRequiredLocalizedField,
  requiredOnRow,
  rowRefused,
  type WriteProblem,
  writeRefused,
} from './check-write.ts';
import { type DocumentVersion, versionProblem } from './document-version.ts';
import { refuseUnknownLocale, writeFailed } from './write-failures.ts';
import {
  columnsOf,
  fieldColumns,
  fieldValues,
  publishedState,
  publishedStateColumns,
  systemColumns,
  systemFields,
  WORKING,
  type WrittenDocument,
} from './written-document.ts';

/**
 * Updates a document in the working state, in the locale of the context
 * (plan repository, ADR 0058): a field that is left out stays as it is,
 * and `null` clears it.
 *
 * Security-critical. What it keeps, beside what `createDocument` keeps:
 * - the version is checked by the `UPDATE` itself, so of two saves based
 *   on one version exactly one wins (ADR 0067);
 * - that statement runs first and locks the row; the row of the locale is
 *   written after it, in the same transaction (ADR 0011);
 * - every save increments `_version`, also one that changes nothing;
 * - the row it leaves holds a value for every field that is required on a
 *   save, also for a field that was not sent, and for a localized one in
 *   the default locale whichever locale was written (ADR 0191). The check
 *   reads the rows after the statements that wrote them, under the lock of
 *   the main row, and a failure rolls the whole update back.
 *
 * The order of the outcomes: what was sent is checked first, then the
 * hooks run, then the document is looked for and its version compared,
 * then a unique value may be taken, and the row is checked last.
 *
 * @throws CmsError `VALIDATION_FAILED` when the input or the version is refused, or the document would be left without a required value; nothing is written
 * @throws CmsError `NOT_FOUND` when there is no document with that id
 * @throws CmsError `VERSION_CONFLICT` when the document has another version; the details hold it
 * @throws CmsError `UNIQUE_VIOLATION` when a unique field has a value that is taken; nothing is written
 * @throws CmsError `DB_QUERY_FAILED` when the database fails in any other way; nothing is written
 */
export async function updateDocument<Collection extends CollectionDefinition>(
  context: WorkingContext,
  collection: Collection,
  target: DocumentVersion,
  input: unknown,
): Promise<WrittenDocument<Collection>> {
  return updateDocumentWithHooks(undefined, context, collection, target, input);
}

/**
 * `updateDocument` with hooks of its own in place of the hooks of the core.
 * **Only a test calls it,** to see what an update does with a hook that
 * sets or clears a field: hooks registered by plugins come with the plugin
 * API. It is not exported from the package.
 *
 * @param hooks the hooks to run, or `undefined` for the hooks of the core
 */
export async function updateDocumentWithHooks<Collection extends CollectionDefinition>(
  hooks: readonly BeforeWriteHook[] | undefined,
  context: WorkingContext,
  collection: Collection,
  target: DocumentVersion,
  input: unknown,
): Promise<WrittenDocument<Collection>> {
  refuseUnknownLocale(context, collection);

  // What arrives here came from a request, whatever the types say.
  const id: unknown = target.id;
  const version: unknown = target.version;
  const problems: WriteProblem[] = [];
  const unversioned = versionProblem(version, 'An update');
  if (unversioned !== undefined) problems.push(unversioned);
  const checked = checkWrite({
    collection,
    operation: 'update',
    locale: context.locale,
    defaultLocale: context.defaultLocale,
    input,
  });
  if (!checked.ok) problems.push(...checked.problems);
  if (!checked.ok || problems.length > 0) throw writeRefused(collection, problems);

  // An id that could not be one names no document. It never reaches a
  // query, where the database would refuse it as a broken uuid.
  if (typeof id !== 'string' || !UUID_AS_SENT.test(id)) throw notFound(collection);

  const fields = Object.values(collection.fields);
  const actor = context.actor.kind === 'user' ? context.actor.id : null;

  let rows: { main: Record<string, unknown>; locale: Record<string, unknown> };
  try {
    rows = await context.database.transaction().execute(async (transaction) => {
      // The hooks run first (ADR 0072). One may read the document, without a lock:
      // every save increments the version and the UPDATE below checks it,
      // so a save that slipped in between fails this one as a conflict.
      const values = await runBeforeWrite(
        {
          transaction,
          perspective: 'working',
          actor: context.actor,
          locale: context.locale,
          collection,
        },
        { operation: 'update', id, values: checked.values },
        context.defaultLocale,
        hooks,
      );
      const { main, localized } = columnsOf(collection, values);
      const content = transaction.withSchema(WORKING);

      // The one statement that must be atomic: the check of the version and
      // the write are the same statement (ADR 0067). It is the first that
      // writes, and it takes the row lock.
      const row = await content
        .updateTable(mainTableName(collection.name))
        .set((expression) => ({
          ...main,
          _version: expression('_version', '+', 1),
          _updated_at: sql`pg_catalog.now()`,
          _updated_by: actor,
        }))
        .where('id', '=', id)
        .where('_version', '=', version)
        .returning((expression) => [
          ...systemColumns(expression),
          ...(collection.drafts ? publishedStateColumns(expression) : []),
          ...fieldColumns(expression, collection, false),
        ])
        .executeTakeFirst();

      if (row === undefined) {
        // A second query, on purpose (ADR 0067): the first decided that
        // nothing is written, and this one only chooses the answer. Another
        // transaction can change the document in between, so the version
        // reported here can already be stale.
        const current = await content
          .selectFrom(mainTableName(collection.name))
          .select('_version')
          .where('id', '=', id)
          .executeTakeFirst();
        throw current === undefined
          ? notFound(collection)
          : versionConflict(collection, current._version);
      }

      const locales = localeTableName(collection.name);
      if (Object.keys(localized).length > 0) {
        await content
          .insertInto(locales)
          .values({ ...localized, _document_id: id, _locale: context.locale })
          .onConflict((conflict) =>
            conflict.columns(['_document_id', '_locale']).doUpdateSet(localized),
          )
          .execute();
      }
      // The row of the locale as it is now. A locale that was never written has none.
      const localeRow = fields.some((field) => field.localized === true)
        ? await content
            .selectFrom(locales)
            .select((expression) => fieldColumns(expression, collection, true))
            .where('_document_id', '=', id)
            .where('_locale', '=', context.locale)
            .executeTakeFirst()
        : undefined;

      // The row as this update leaves it (ADR 0191). A field of the main
      // table is in what the UPDATE returned. A localized one is asked for
      // in the default locale: that is the row just read, or one more read
      // when another locale was written, and only when a localized field
      // is required on a save at all. The UPDATE above holds the lock of
      // the main row, and every write of a locale row follows such an
      // UPDATE, so these are the rows that will be committed.
      const defaultLocaleRow =
        context.locale === context.defaultLocale
          ? localeRow
          : hasRequiredLocalizedField(collection)
            ? await content
                .selectFrom(locales)
                .select((expression) => fieldColumns(expression, collection, true))
                .where('_document_id', '=', id)
                .where('_locale', '=', context.defaultLocale)
                .executeTakeFirst()
            : undefined;
      const lacking = requiredOnRow({
        collection,
        locale: context.locale,
        defaultLocale: context.defaultLocale,
        values: fieldValues(collection, row, defaultLocaleRow ?? {}),
        written: new Set(values.keys()),
      });
      // Thrown inside the transaction: everything above is rolled back.
      if (lacking.length > 0) throw rowRefused(collection, lacking);

      return { main: row, locale: localeRow ?? {} };
    });
  } catch (error) {
    throw writeFailed(collection, context.locale, error);
  }

  const values = fieldValues(collection, rows.main, rows.locale);
  // The shape is the collection's by construction: one entry for each field
  // of the definition, and the system fields from the row.
  const system = systemFields(rows.main);
  return {
    ...values,
    ...system,
    // A save of a published document makes it `changed` (ADR 0084).
    ...(collection.drafts ? publishedState(system._version, rows.main) : {}),
  } as WrittenDocument<Collection>;
}
