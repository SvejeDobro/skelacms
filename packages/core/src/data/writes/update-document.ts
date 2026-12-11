import { type ExpressionBuilder, sql } from 'kysely';

import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import type { Tables } from '../database.ts';
import { runBeforeWrite } from '../hooks/before-write.ts';
import { columnName, localeTableName, mainTableName } from '../migrations/database-names.ts';
import type { RequestContext } from '../request-context.ts';
import { checkWrite, type WriteProblem, writeRefused } from './check-write.ts';
import { refuseUnknownLocale, writeFailed } from './write-failures.ts';
import {
  columnsOf,
  systemColumns,
  systemFields,
  WORKING,
  type WrittenDocument,
} from './written-document.ts';

/** Which document an update changes, and the version it was based on. */
export interface DocumentVersion {
  readonly id: string;
  /** The `_version` the caller last read. There is no way to save without it. */
  readonly version: number;
}

/** The largest value of the column `_version`, an `integer`. */
const MAX_VERSION = 2_147_483_647;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
 * - every save increments `_version`, also one that changes nothing.
 *
 * @throws CmsError `VALIDATION_FAILED` when the input or the version is refused; nothing is written
 * @throws CmsError `NOT_FOUND` when there is no document with that id
 * @throws CmsError `VERSION_CONFLICT` when the document has another version; the details hold it
 * @throws CmsError `UNIQUE_VIOLATION` when a unique field has a value that is taken; nothing is written
 * @throws CmsError `DB_QUERY_FAILED` when the database fails in any other way; nothing is written
 */
export async function updateDocument<Collection extends CollectionDefinition>(
  context: RequestContext,
  collection: Collection,
  target: DocumentVersion,
  input: unknown,
): Promise<WrittenDocument<Collection>> {
  refuseUnknownLocale(context, collection);

  // What arrives here came from a request, whatever the types say.
  const id: unknown = target.id;
  const version: unknown = target.version;
  const problems: WriteProblem[] = [];
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > MAX_VERSION
  ) {
    problems.push({
      field: '_version',
      rule: 'version',
      message: 'An update names the version it was based on, a whole number from 1 up.',
    });
  }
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
  if (typeof id !== 'string' || !UUID.test(id)) throw notFound(collection);

  // Names come from the definition, which passed the config validator.
  const fields = Object.entries(collection.fields);
  const read = (expression: ExpressionBuilder<Tables, string>, wanted: boolean) =>
    fields
      .filter(([, field]) => (field.localized === true) === wanted)
      .map(([name, field]) => readColumn(expression, field, columnName(name)));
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
        .returning((expression) => [...systemColumns(expression), ...read(expression, false)])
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
          : new CmsError(
              ERROR_CODES.VERSION_CONFLICT,
              `The document of "${collection.name}" was changed since it was read.`,
              {
                details: {
                  collection: collection.name,
                  currentVersion: Number(current._version),
                },
              },
            );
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
      const localeRow = fields.some(([, field]) => field.localized === true)
        ? await content
            .selectFrom(locales)
            .select((expression) => read(expression, true))
            .where('_document_id', '=', id)
            .where('_locale', '=', context.locale)
            .executeTakeFirst()
        : undefined;
      return { main: row, locale: localeRow ?? {} };
    });
  } catch (error) {
    throw writeFailed(collection, context.locale, error);
  }

  const values = Object.fromEntries(
    fields.map(([name, field]) => [
      name,
      stored((field.localized === true ? rows.locale : rows.main)[columnName(name)]),
    ]),
  );
  // The shape is the collection's by construction: one entry for each field
  // of the definition, and the system fields from the row.
  return { ...values, ...systemFields(rows.main) } as WrittenDocument<Collection>;
}

/**
 * How the column of a field is read, so that the value comes back as the
 * text a write takes.
 *
 * A date is formatted by the database. The driver would make it a
 * JavaScript date at local midnight, and a cast to text follows the
 * `DateStyle` of the session, which a role or a database can change.
 */
function readColumn(
  expression: ExpressionBuilder<Tables, string>,
  field: FieldDefinition,
  column: string,
) {
  return field.type === 'date'
    ? sql<string | null>`pg_catalog.to_char(${expression.ref(column)}, 'YYYY-MM-DD')`.as(column)
    : expression.ref(column).as(column);
}

function stored(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string')
    throw new TypeError('The database returned a value of a field that is not text.');
  return value;
}

/** The same answer for an id that could not be one and for one that names nothing. */
function notFound(collection: CollectionDefinition): CmsError {
  return new CmsError(ERROR_CODES.NOT_FOUND, `There is no such document of "${collection.name}".`, {
    details: { collection: collection.name },
  });
}
