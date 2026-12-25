import { randomUUID } from 'node:crypto';

import { sql } from 'kysely';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import { withDataPart } from '../field-types/data-parts.ts';
import type { FieldValue } from '../value-kind.ts';
import { runBeforeWrite } from '../hooks/before-write.ts';
import { localeTableName, mainTableName } from '../migrations/database-names.ts';
import type { WorkingContext } from '../request-context.ts';
import { checkStored, checkWrite, problemAt, writeRefused } from './check-write.ts';
import { type Clock, readClock } from './clock.ts';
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
 * Creates a document in the working state, in the locale of the context
 * (plan repository, ADR 0058). The golden example of a write operation.
 *
 * Security-critical. What it keeps:
 * - nothing reaches a query before `checkWrite` accepted the input, and what
 *   a hook sets is checked again before it is written;
 * - every value is a parameter, and every table and column name comes from
 *   the definition, never from the input (ADR 0066);
 * - the main row and the row of the locale are one transaction (ADR 0011);
 * - an error never repeats a value that was sent, and no error of the driver
 *   leaves the operation: see `queryFailed`.
 *
 * @throws CmsError `VALIDATION_FAILED` when the input is refused; nothing is written
 * @throws CmsError `UNIQUE_VIOLATION` when a unique field has a value that is taken; nothing is written
 * @throws CmsError `DB_QUERY_FAILED` when the database fails in any other way; nothing is written
 */
export async function createDocument<Collection extends CollectionDefinition>(
  context: WorkingContext,
  collection: Collection,
  input: unknown,
): Promise<WrittenDocument<Collection>> {
  refuseUnknownLocale(context, collection);

  const checked = checkWrite({
    collection,
    operation: 'create',
    locale: context.locale,
    defaultLocale: context.defaultLocale,
    input,
  });
  if (!checked.ok) throw writeRefused(collection, checked.problems);

  const sent = new Map(checked.values);
  // The fields "now" is to fill: the clock is the database's, asked inside
  // the transaction (ADR 0162).
  const fromTheClock: {
    name: string;
    field: FieldDefinition;
    now: (clock: Clock) => FieldValue;
  }[] = [];
  for (const [name, field] of Object.entries(collection.fields)) {
    if (sent.has(name) || !('defaultFrom' in field)) continue;
    if (field.defaultFrom === 'now') {
      const now = withDataPart(field, (part) => part.now);
      if (now === undefined) {
        throw new TypeError(
          `The type of "${name}" has no "now". The config validator refuses such a definition.`,
        );
      }
      fromTheClock.push({ name, field, now });
    } else sent.set(name, randomUUID());
  }
  const actor = context.actor.kind === 'user' ? context.actor.id : null;

  let rows: { main: Record<string, unknown>; locale: Record<string, unknown> };
  try {
    rows = await context.database.transaction().execute(async (transaction) => {
      if (fromTheClock.length > 0) {
        // One question for the whole write, and none when no field asks.
        const clock = await readClock(transaction, context.timeZone);
        for (const { name, field, now } of fromTheClock) {
          // The date or the instant, as the type of the field says. A value
          // of the write like one that was sent: the same rules.
          const value = now(clock);
          const found = checkStored(name, field, value);
          if (found.length > 0) {
            throw writeRefused(
              collection,
              found.map((one) => problemAt(name, one)),
            );
          }
          sent.set(name, value);
        }
      }
      // The hooks run in the transaction of the write (ADR 0011), and what
      // they set is checked like input.
      const values = await runBeforeWrite(
        {
          transaction,
          perspective: 'working',
          actor: context.actor,
          locale: context.locale,
          collection,
        },
        { operation: 'create', values: sent },
        context.defaultLocale,
      );
      const { main, localized } = columnsOf(collection, values);
      const content = transaction.withSchema(WORKING);
      const row = await content
        .insertInto(mainTableName(collection.name))
        .values({
          ...main,
          _version: 1,
          _created_at: sql`pg_catalog.now()`,
          _updated_at: sql`pg_catalog.now()`,
          _created_by: actor,
          _updated_by: actor,
        })
        .returning((expression) => [
          ...systemColumns(expression),
          ...(collection.drafts ? publishedStateColumns(expression) : []),
          ...fieldColumns(expression, collection, false),
        ])
        .executeTakeFirstOrThrow();

      // The row of the locale, read back as it was written. A create that
      // sets no localized field writes none.
      const localeRow =
        Object.keys(localized).length > 0
          ? await content
              .insertInto(localeTableName(collection.name))
              .values({ ...localized, _document_id: row['id'], _locale: context.locale })
              .returning((expression) => fieldColumns(expression, collection, true))
              .executeTakeFirstOrThrow()
          : {};
      return { main: row, locale: localeRow };
    });
  } catch (error) {
    throw writeFailed(collection, context.locale, error);
  }

  // What the database holds, not what was sent: the same text a read
  // returns after it, as `updateDocument` returns it.
  const fields = fieldValues(collection, rows.main, rows.locale);
  // The shape is the collection's by construction: one entry for each field
  // of the definition, and the system fields from the row.
  const system = systemFields(rows.main);
  return {
    ...fields,
    ...system,
    // What the row says, not what a new document must be: the database's word.
    ...(collection.drafts ? publishedState(system._version, rows.main) : {}),
  } as WrittenDocument<Collection>;
}
