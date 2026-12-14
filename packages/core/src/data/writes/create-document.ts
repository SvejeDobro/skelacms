import { randomUUID } from 'node:crypto';

import { sql } from 'kysely';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { runBeforeWrite } from '../hooks/before-write.ts';
import { localeTableName, mainTableName } from '../migrations/database-names.ts';
import type { WorkingContext } from '../request-context.ts';
import { checkWrite, writeRefused, type WriteValue } from './check-write.ts';
import { refuseUnknownLocale, writeFailed } from './write-failures.ts';
import {
  columnsOf,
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
  for (const [name, field] of Object.entries(collection.fields)) {
    if (sent.has(name) || !('defaultFrom' in field)) continue;
    sent.set(name, generatedDefault(field.defaultFrom));
  }
  const actor = context.actor.kind === 'user' ? context.actor.id : null;

  let written: { system: Record<string, unknown>; values: ReadonlyMap<string, WriteValue> };
  try {
    written = await context.database.transaction().execute(async (transaction) => {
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
        ])
        .executeTakeFirstOrThrow();

      if (Object.keys(localized).length > 0) {
        await content
          .insertInto(localeTableName(collection.name))
          .values({ ...localized, _document_id: row.id, _locale: context.locale })
          .execute();
      }
      return { system: row, values };
    });
  } catch (error) {
    throw writeFailed(collection, context.locale, error);
  }

  const fields = Object.fromEntries(
    Object.keys(collection.fields).map((name) => [name, written.values.get(name) ?? null]),
  );
  // The shape is the collection's by construction: one entry for each field
  // of the definition, and the system fields from the row.
  const system = systemFields(written.system);
  return {
    ...fields,
    ...system,
    // What the row says, not what a new document must be: the database's word.
    ...(collection.drafts ? publishedState(system._version, written.system) : {}),
  } as WrittenDocument<Collection>;
}

function generatedDefault(from: 'now' | 'uuid'): WriteValue {
  switch (from) {
    case 'uuid':
      return randomUUID();
    case 'now':
      // Temporary: the date in UTC. For a project in Croatia "today" is
      // still yesterday between midnight and 1 or 2 in the morning. The time
      // zone of a project comes with its configuration.
      return new Date().toISOString().slice(0, 10);
  }
}
