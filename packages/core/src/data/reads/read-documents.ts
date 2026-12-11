import { type Expression, type ExpressionBuilder, sql, type SqlBool } from 'kysely';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { InferDocument, Perspective } from '../../schema/infer-document.ts';
import type { Tables } from '../database.ts';
import { notFound, stored } from '../document-values.ts';
import { localeTableName, mainTableName } from '../migrations/database-names.ts';
import { queryFailed } from '../query-failed.ts';
import type { RequestContext } from '../request-context.ts';
import { UUID_AS_SENT, UUID_AS_STORED } from '../uuid.ts';
import type { SystemFields } from '../writes/written-document.ts';
import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { type CheckedQuery, checkQuery, type Condition, queryRefused } from './check-query.ts';
import { writeCursor } from './cursor.ts';
import { type ReadableField, schemaOf } from './readable-fields.ts';
import type { SortKey } from './sort-key.ts';

/**
 * Reading documents (plan repository, ADR 0005, 0073 to 0078).
 *
 * Security-critical. What it keeps:
 * - a read runs on the connection of its perspective, which the context
 *   holds together by type: `published` is read as the delivery role, and
 *   the database refuses that role everything outside `published`;
 * - the perspective becomes a schema in one place, `boundTo`, and nothing
 *   below it names a schema;
 * - a statement is built only from a query that `checkQuery` returned:
 *   columns come from the storage model, operators from a fixed table, and
 *   every value is a parameter, the pattern of a text match and its escape
 *   character included;
 * - the fields selected are those of the perspective, so a private field is
 *   not read in `published`, where it has no column;
 * - dates and times are formatted by the database, never parsed by the
 *   driver (see CONTRIBUTING.md);
 * - no error of the driver leaves an operation: see `queryFailed`.
 */

/** The names of the fields of a collection that are private. */
type PrivateFields<Collection extends CollectionDefinition> =
  Collection extends CollectionDefinition<string, boolean, infer Fields>
    ? {
        [Name in keyof Fields]: Fields[Name] extends { private: true } ? Name : never;
      }[keyof Fields]
    : never;

/**
 * A document as a read returns it, in the locale of the context.
 *
 * In `published` it has no private field and no `_version`. Which system
 * fields of the published state the API returns is decided with publishing
 * (ADR 0062).
 */
export type ReadDocument<
  Collection extends CollectionDefinition,
  P extends Perspective,
> = P extends 'published'
  ? Omit<SystemFields, '_version'> &
      Omit<InferDocument<Collection, 'published'>, 'id' | PrivateFields<Collection>>
  : SystemFields & Omit<InferDocument<Collection>, 'id'>;

export interface DocumentList<Document> {
  readonly documents: readonly Document[];
  /**
   * What to send as `after` for the next page, with the same sort. Absent
   * on the last page. There is no total (ADR 0078).
   */
  readonly nextCursor?: string;
}

const MAIN = 'm';
const LOCALE = 'l';

/**
 * The query builder of a context, bound to the schema of its perspective.
 * The one place where a read meets a schema: everything below builds on
 * what this returns and writes no schema of its own (ADR 0026, 0073).
 */
function boundTo(context: RequestContext) {
  return context.database.withSchema(schemaOf(context.perspective));
}

/**
 * Lists documents of a collection in the perspective and the locale of the context.
 *
 * @param input `{ filter?, sort?, limit?, after? }`, as a caller sent it; `after` is the `nextCursor` of the page before
 * @throws CmsError `VALIDATION_FAILED` when the query is refused; nothing is read
 * @throws CmsError `DB_QUERY_FAILED` when the database fails
 */
export async function listDocuments<
  Collection extends CollectionDefinition,
  Context extends RequestContext,
>(
  context: Context,
  collection: Collection,
  input: unknown,
): Promise<DocumentList<ReadDocument<Collection, Context['perspective']>>> {
  const checked = checkQuery({
    collection,
    perspective: context.perspective,
    locale: context.locale,
    locales: context.locales,
    input,
  });
  if (!checked.ok) throw queryRefused(collection, checked.problems);
  const { query } = checked;
  // One row more than the page, to know whether there is a next one.
  const read = await run(context, collection, query);
  const rows = read.slice(0, query.limit);
  const documents = rows.map(
    (row) => documentOf(query, row) as ReadDocument<Collection, Context['perspective']>,
  );
  const last = rows.at(-1);
  if (read.length <= query.limit || last === undefined) return { documents };
  return { documents, nextCursor: cursorOf(collection, query, last) };
}

/**
 * Reads one document by its id.
 *
 * @throws CmsError `NOT_FOUND` when there is none in this perspective, or the id could not be one
 */
export async function readDocument<
  Collection extends CollectionDefinition,
  Context extends RequestContext,
>(
  context: Context,
  collection: Collection,
  id: unknown,
): Promise<ReadDocument<Collection, Context['perspective']>> {
  // An id that could not be one names no document, and never reaches a query.
  if (typeof id !== 'string' || !UUID_AS_SENT.test(id)) throw notFound(collection);
  const { documents } = await listDocuments(context, collection, {
    filter: { id: { eq: id } },
    sort: [],
    limit: 1,
  });
  const [document] = documents;
  if (document === undefined) throw notFound(collection);
  return document;
}

/** The statement of a checked query. Exported for the tests that read what was built. */
export function buildSelect(
  context: RequestContext,
  collection: CollectionDefinition,
  query: CheckedQuery,
) {
  const fields = [...query.fields.values()];
  let select = boundTo(context).selectFrom(`${mainTableName(collection.name)} as ${MAIN}`);
  // The row of the locale, when the perspective has a localized field. A
  // document without one in this locale is still listed (ADR 0079).
  if (fields.some((field) => field.localized)) {
    select = select.leftJoin(`${localeTableName(collection.name)} as ${LOCALE}`, (join) =>
      join
        .onRef(`${LOCALE}._document_id`, '=', `${MAIN}.id`)
        .on(`${LOCALE}._locale`, '=', query.locale),
    );
  }

  const collation = textCollation(context, query);
  let built = select.select([
    ...fields.map((field) => selected(field).as(field.column)),
    ...(query.perspective === 'working' ? [sql.ref(`${MAIN}._version`).as('_version')] : []),
  ]);
  const { filter } = query;
  if (filter !== undefined) {
    built = built.where((expression) => translated(expression, filter, collation));
  }
  for (const key of query.sort) {
    built = built.orderBy(ordered(key.field, collation), (order) =>
      (key.direction === 'asc' ? order.asc() : order.desc()).nullsLast(),
    );
  }
  const { after } = query;
  if (after !== undefined) {
    const position = [...after.values, after.id];
    built = built.where((expression) => beyond(expression, query.sort, position, collation));
  }
  // One more than the page: the row that says there is a next page.
  return built.limit(query.limit + 1);
}

/**
 * The rows that come after a position in the order of the list (ADR 0078):
 * for each key in turn, the keys before it equal and this one further on.
 * It uses the expressions of the `ORDER BY` exactly, so the same
 * collations, and puts a row without a value last in both directions, as
 * the order does (ADR 0076).
 */
function beyond(
  expression: ExpressionBuilder<Tables, string>,
  sort: readonly SortKey[],
  position: readonly (string | null)[],
  collation: Collation,
): Expression<SqlBool> {
  const alternatives: Expression<SqlBool>[] = [];
  for (const [index, key] of sort.entries()) {
    const value = position[index];
    if (value === undefined)
      throw new TypeError('A position has a value for every key of the sort.');
    // Nothing comes after "no value" in this key: such rows differ in a later key.
    if (value === null) continue;
    const ordering = ordered(key.field, collation);
    const further =
      key.direction === 'asc'
        ? sql<SqlBool>`${ordering} > ${value}`
        : sql<SqlBool>`${ordering} < ${value}`;
    const canBeEmpty = key.field.type !== 'id' && key.field.type !== 'time';
    alternatives.push(
      expression.and([
        ...sort.slice(0, index).map((earlier, at) => {
          const same = position[at];
          return same === null || same === undefined
            ? sql<SqlBool>`${columnOf(earlier.field)} IS NULL`
            : sql<SqlBool>`${ordered(earlier.field, collation)} = ${same}`;
        }),
        canBeEmpty ? sql<SqlBool>`(${further} OR ${columnOf(key.field)} IS NULL)` : further,
      ]),
    );
  }
  return expression.or(alternatives);
}

/** The cursor of a row: the values of its sort keys, as the database returned them, and its id. */
function cursorOf(
  collection: CollectionDefinition,
  query: CheckedQuery,
  row: Readonly<Record<string, unknown>>,
): string {
  const values = query.sort.slice(0, -1).map((key) => stored(row[key.field.column]));
  const id = stored(row['id']);
  const cursor =
    id === null ? undefined : writeCursor({ values, id }, query.fingerprint, query.sort);
  if (cursor === undefined) {
    // A value of a sort key too long for a cursor (ADR 0078). Refused aloud:
    // a page without `nextCursor` would say that the list ends here.
    throw new CmsError(
      ERROR_CODES.VALIDATION_FAILED,
      `A list of "${collection.name}" cannot be continued in this order: a value it is sorted by is too long for a cursor.`,
      {
        details: {
          collection: collection.name,
          problems: [
            {
              path: 'sort',
              rule: 'cursor',
              message:
                'A value of a sort key of the last row of this page is too long for a cursor. Sort by another field.',
            },
          ],
        },
      },
    );
  }
  return cursor;
}

async function run(
  context: RequestContext,
  collection: CollectionDefinition,
  query: CheckedQuery,
): Promise<Record<string, unknown>[]> {
  try {
    return await buildSelect(context, collection, query).execute();
  } catch (error) {
    throw queryFailed(error);
  }
}

/** The column of a field, in the table it lives in. The name is the storage model's. */
function columnOf(field: ReadableField) {
  return sql.ref(`${field.localized ? LOCALE : MAIN}.${field.column}`);
}

/** A column as it is selected: dates and times as text the database formatted. */
function selected(field: ReadableField) {
  const column = columnOf(field);
  switch (field.type) {
    case 'date':
      return sql<string | null>`pg_catalog.to_char(${column}, 'YYYY-MM-DD')`;
    case 'time':
      return sql<string>`pg_catalog.to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
    case 'text':
    case 'slug':
    case 'enum':
    case 'id':
      return sql<string | null>`${column}`;
  }
}

/**
 * The ICU collation text is matched and sorted under, as an identifier (ADR
 * 0077). **The list of the project's locales is the only source of its
 * name:** the locale is the entry of that list which the context chose, and
 * what a request sent never becomes part of a statement. It is written
 * through `sql.id`, which quotes it.
 */
function textCollation(context: RequestContext, query: CheckedQuery) {
  const locale = context.locales.find((candidate) => candidate === query.locale);
  if (locale === undefined || locale !== context.locale) {
    throw new TypeError('A query is read in the locale of its context.');
  }
  return sql.id(`${locale}-x-icu`);
}

type Collation = ReturnType<typeof sql.id>;

/** What a sort orders by: text in the order of the locale, a slug and an option by code point. */
function ordered(field: ReadableField, collation: Collation) {
  const column = columnOf(field);
  switch (field.type) {
    case 'text':
      return sql`${column} COLLATE ${collation}`;
    case 'slug':
    case 'enum':
      return sql`${column} COLLATE "C"`;
    case 'date':
    case 'time':
    case 'id':
      return sql`${column}`;
  }
}

/** A value as the pattern of LIKE takes it literally: its three special characters escaped. */
export function escapedForLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function translated(
  expression: ExpressionBuilder<Tables, string>,
  condition: Condition,
  collation: Collation,
): Expression<SqlBool> {
  switch (condition.kind) {
    case 'and':
      return expression.and(
        condition.conditions.map((part) => translated(expression, part, collation)),
      );
    case 'or':
      return expression.or(
        condition.conditions.map((part) => translated(expression, part, collation)),
      );
    case 'not':
      return expression.not(translated(expression, condition.condition, collation));
    case 'compare': {
      const column = columnOf(condition.field);
      switch (condition.operator) {
        case 'eq':
          return sql<SqlBool>`${column} = ${condition.value}`;
        case 'ne':
          // Also true for a field without a value (ADR 0075).
          return sql<SqlBool>`${column} IS DISTINCT FROM ${condition.value}`;
        case 'lt':
          return sql<SqlBool>`${column} < ${condition.value}`;
        case 'lte':
          return sql<SqlBool>`${column} <= ${condition.value}`;
        case 'gt':
          return sql<SqlBool>`${column} > ${condition.value}`;
        case 'gte':
          return sql<SqlBool>`${column} >= ${condition.value}`;
      }
    }
    // eslint-disable-next-line no-fallthrough -- every case above returns
    case 'in':
      return sql<SqlBool>`${columnOf(condition.field)} IN (${sql.join(condition.values)})`;
    case 'match': {
      const escaped = escapedForLike(condition.value);
      const pattern = condition.operator === 'contains' ? `%${escaped}%` : `${escaped}%`;
      // Which letters are the same letter is ICU's to say, not the locale
      // the database was created with (ADR 0075). The escape character is
      // a parameter: a literal backslash would depend on a session setting.
      return sql<SqlBool>`(${columnOf(condition.field)} COLLATE ${collation}) ILIKE ${pattern} ESCAPE ${'\\'}`;
    }
    case 'empty': {
      const column = columnOf(condition.field);
      // For text, empty is no value or the empty string (ADR 0079).
      const isText = condition.field.type === 'text' || condition.field.type === 'slug';
      if (condition.isEmpty) {
        return isText
          ? sql<SqlBool>`(${column} IS NULL OR ${column} = ${''})`
          : sql<SqlBool>`${column} IS NULL`;
      }
      return isText
        ? sql<SqlBool>`(${column} IS NOT NULL AND ${column} <> ${''})`
        : sql<SqlBool>`${column} IS NOT NULL`;
    }
  }
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A row as a document: one entry for each field of the perspective, by its name. */
function documentOf(
  query: CheckedQuery,
  row: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  for (const field of query.fields.values()) {
    const value = stored(row[field.column]);
    if (
      (field.type === 'id' && (value === null || !UUID_AS_STORED.test(value))) ||
      (field.type === 'time' && (value === null || !TIME.test(value)))
    ) {
      throw new TypeError('The database returned system columns that are not what a document has.');
    }
    document[field.name] = value;
  }
  if (query.perspective === 'working') {
    const version = row['_version'];
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      throw new TypeError('The database returned system columns that are not what a document has.');
    }
    document['_version'] = version;
  }
  return document;
}
