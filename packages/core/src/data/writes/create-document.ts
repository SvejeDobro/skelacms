import { randomUUID } from 'node:crypto';

import { sql } from 'kysely';

import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { InferDocument } from '../../schema/infer-document.ts';
import {
  columnName,
  localeTableName,
  mainTableName,
  OBJECT_NAMES,
} from '../migrations/database-names.ts';
import { queryFailed } from '../query-failed.ts';
import type { RequestContext } from '../request-context.ts';
import { checkWrite, writeRefused, type WriteValue } from './check-write.ts';

/** The schema of the working state (plan repository, ADR 0026). Always written out. */
const WORKING = 'content';

/** The system fields of a document, as the API names them (plan repository, ADR 0062). */
export interface SystemFields {
  readonly id: string;
  /** Incremented on every save. The ETag of REST and the `version` of GraphQL. */
  readonly _version: number;
  /** ISO 8601, in UTC. */
  readonly _createdAt: string;
  /** ISO 8601, in UTC. */
  readonly _updatedAt: string;
}

/** A document as a write returns it: in the working state, in the locale of the write. */
export type WrittenDocument<Collection extends CollectionDefinition> = SystemFields &
  Omit<InferDocument<Collection>, 'id'>;

/**
 * Creates a document in the working state, in the locale of the context
 * (plan repository, ADR 0058).
 *
 * Security-critical. What it keeps:
 * - nothing reaches a query before `checkWrite` accepted the input;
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
  context: RequestContext,
  collection: Collection,
  input: unknown,
): Promise<WrittenDocument<Collection>> {
  if (!context.locales.includes(context.locale)) {
    throw writeRefused(collection, [
      {
        field: '',
        rule: 'locale',
        message: 'The locale of the write is not a locale of the project.',
      },
    ]);
  }

  const checked = checkWrite({
    collection,
    operation: 'create',
    locale: context.locale,
    defaultLocale: context.defaultLocale,
    input,
  });
  if (!checked.ok) throw writeRefused(collection, checked.problems);

  const values = new Map(checked.values);
  for (const [name, field] of Object.entries(collection.fields)) {
    if (values.has(name) || !('defaultFrom' in field)) continue;
    values.set(name, generatedDefault(field.defaultFrom));
  }

  // Names come from the definition, which passed the config validator.
  const main: Record<string, unknown> = {};
  const localized: Record<string, unknown> = {};
  for (const [name, value] of values) {
    const target = collection.fields[name]?.localized === true ? localized : main;
    target[columnName(name)] = value;
  }
  const actor = context.actor.kind === 'user' ? context.actor.id : null;

  let system: Record<string, unknown>;
  try {
    system = await context.database.transaction().execute(async (transaction) => {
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
        .returning(['id', '_version', '_created_at', '_updated_at'])
        .executeTakeFirstOrThrow();

      if (Object.keys(localized).length > 0) {
        await content
          .insertInto(localeTableName(collection.name))
          .values({ ...localized, _document_id: row.id, _locale: context.locale })
          .execute();
      }
      return row;
    });
  } catch (error) {
    // The driver's error never leaves: its detail quotes the row.
    throw uniqueViolation(collection, context.locale, error) ?? queryFailed(error);
  }

  const fields = Object.fromEntries(
    Object.keys(collection.fields).map((name) => [name, values.get(name) ?? null]),
  );
  // The shape is the collection's by construction: one entry for each field
  // of the definition, and the system fields from the row.
  return {
    ...fields,
    id: text(system['id']),
    _version: Number(system['_version']),
    _createdAt: timestamp(system['_created_at']),
    _updatedAt: timestamp(system['_updated_at']),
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

/** SQLSTATE of a row that breaks a unique constraint or index. */
const UNIQUE_VIOLATION_STATE = '23505';

/**
 * The error of a unique field whose value is taken, or nothing when the
 * failure was another one.
 *
 * It names the field and the locale. It holds neither the value nor the
 * other document, and not the error of the driver either: that one quotes
 * the value in its detail.
 */
function uniqueViolation(
  collection: CollectionDefinition,
  locale: string,
  error: unknown,
): CmsError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  if (code !== UNIQUE_VIOLATION_STATE || typeof constraint !== 'string') return undefined;

  for (const [name, field] of Object.entries(collection.fields)) {
    if (field.unique === undefined) continue;
    if (OBJECT_NAMES.unique(collection.id, field.id) !== constraint) continue;
    return new CmsError(
      ERROR_CODES.UNIQUE_VIOLATION,
      `Another document of "${collection.name}" already has this value of "${name}".`,
      {
        details: {
          collection: collection.name,
          field: name,
          ...(field.localized === true ? { locale } : {}),
        },
      },
    );
  }
  return undefined;
}

function text(value: unknown): string {
  if (typeof value !== 'string')
    throw new TypeError('The database returned an id that is not text.');
  return value;
}

function timestamp(value: unknown): string {
  if (!(value instanceof Date))
    throw new TypeError('The database returned a time that is not a time.');
  return value.toISOString();
}
