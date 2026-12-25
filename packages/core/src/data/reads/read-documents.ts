import { type Expression, type ExpressionBuilder, sql, type SqlBool } from 'kysely';

import { icuCollationOf } from '../collation.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { InferDocument, Perspective } from '../../schema/infer-document.ts';
import type { Tables } from '../database.ts';
import { notFound, storedAs, storedListAs } from '../document-values.ts';
import { jsonFromText } from '../json-value.ts';
import { hasInstantForm } from '../instant.ts';
import { instantText } from '../instant-sql.ts';
import { type FieldValue, hasKind, type ScalarValue } from '../value-kind.ts';
import { localeTableName, mainTableName } from '../migrations/database-names.ts';
import { queryFailed } from '../query-failed.ts';
import type { RequestContext } from '../request-context.ts';
import { UUID_AS_SENT, UUID_AS_STORED } from '../uuid.ts';
import {
  publishedState,
  type SystemFields,
  type WrittenDocument,
} from '../writes/written-document.ts';
import { type CheckedQuery, checkQuery, type Condition, queryRefused } from './check-query.ts';
import type { Comparison } from './filter-operator.ts';
import { writeCursor } from './cursor.ts';
import type { ReadableField } from './readable-field.ts';
import { isReadIn, schemaOf } from './readable-fields.ts';
import { readPartOf } from './read-parts.ts';
import type { SortKey } from './sort-key.ts';

/**
 * Reading documents (plan repository, ADR 0005, 0073 to 0079).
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
 * A document as a read returns it, in the locale of the context (ADR 0062, 0088).
 *
 * In `published` it has no private field and no version counter, and in
 * a collection with drafts it says when it was published. In `working` it
 * is what a write returns: with `_version` and, in a collection with
 * drafts, `_status` and `_publishedAt`.
 */
export type ReadDocument<
  Collection extends CollectionDefinition,
  P extends Perspective,
> = P extends 'published'
  ? Omit<SystemFields, '_version'> &
      PublishedAtOf<Collection> &
      Omit<InferDocument<Collection, 'published'>, 'id' | PrivateFields<Collection>>
  : WrittenDocument<Collection>;

/**
 * When a document in `published` was published, for a collection with
 * drafts; nothing for one without (plan repository, ADR 0186). Such a
 * collection has no publish: its document there, when it is delivered, is
 * the saved one, and has no such time. A collection whose type does not
 * say may have it.
 */
export type PublishedAtOf<Collection extends CollectionDefinition> =
  Collection extends CollectionDefinition<string, infer Drafts>
    ? [Drafts] extends [true]
      ? { readonly _publishedAt: string }
      : [Drafts] extends [false]
        ? unknown
        : { readonly _publishedAt?: string }
    : never;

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
/** The row of the default locale, joined when the read falls back to it (ADR 0079). */
const DEFAULT_LOCALE = 'd';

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
 * @param input `{ filter?, sort?, limit?, after?, fallback? }`, as a caller sent it; `after` is the `nextCursor` of the page before, and `fallback: true` gives an empty localized field the value of the default locale
 * @throws CmsError `VALIDATION_FAILED` when the query is refused; nothing is read
 * @throws CmsError `NOT_FOUND` when the collection has nothing in this perspective: one without drafts that is not delivered, in `published` (ADR 0185, 0186); nothing is read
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
  // A collection that has nothing in the schema of this perspective is not
  // there: a collection without drafts in `published` that is not
  // delivered (ADR 0185, 0186). The answer is that of a document that does
  // not exist, before the query is read and before any SQL. The list of
  // the storage model decides, the one that says what a query may name
  // (ADR 0074): no field, no collection.
  if (!isReadIn(collection, context.perspective)) throw notFound(collection);
  const checked = checkQuery({
    collection,
    perspective: context.perspective,
    locale: context.locale,
    locales: context.locales,
    defaultLocale: context.defaultLocale,
    input,
  });
  if (!checked.ok) throw queryRefused(collection, checked.problems);
  const { query } = checked;
  // One row more than the page, to know whether there is a next one.
  const read = await run(context, collection, query);
  const rows = read.slice(0, query.limit);
  const documents = rows.map(
    (row) => documentOf(collection, query, row) as ReadDocument<Collection, Context['perspective']>,
  );
  const last = rows.at(-1);
  if (read.length <= query.limit || last === undefined) return { documents };
  return { documents, nextCursor: cursorOf(collection, query, last) };
}

/**
 * Reads one document by its id.
 *
 * @param options `fallback: true` gives an empty localized field the value of the default locale (ADR 0079)
 * @throws CmsError `NOT_FOUND` when there is none in this perspective, or the id could not be one
 */
export async function readDocument<
  Collection extends CollectionDefinition,
  Context extends RequestContext,
>(
  context: Context,
  collection: Collection,
  id: unknown,
  options: { readonly fallback?: boolean } = {},
): Promise<ReadDocument<Collection, Context['perspective']>> {
  // An id that could not be one names no document, and never reaches a query.
  if (typeof id !== 'string' || !UUID_AS_SENT.test(id)) throw notFound(collection);
  const { documents } = await listDocuments(context, collection, {
    filter: { id: { eq: id } },
    sort: [],
    limit: 1,
    fallback: options.fallback === true,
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
  // Like the locale, the default locale is the context's own (ADR 0077).
  const { fallbackLocale } = query;
  if (fallbackLocale !== undefined && fallbackLocale !== context.defaultLocale) {
    throw new TypeError('A query falls back to the default locale of its context.');
  }
  let select = boundTo(context).selectFrom(`${mainTableName(collection.name)} as ${MAIN}`);
  // The row of the locale, when the perspective has a localized field. A
  // document without one in this locale is still listed (ADR 0079).
  if (fields.some((field) => field.localized)) {
    select = select.leftJoin(`${localeTableName(collection.name)} as ${LOCALE}`, (join) =>
      join
        .onRef(`${LOCALE}._document_id`, '=', `${MAIN}.id`)
        .on(`${LOCALE}._locale`, '=', query.locale),
    );
    // And the row of the default locale, when the read asked for fallback.
    if (fallbackLocale !== undefined) {
      select = select.leftJoin(`${localeTableName(collection.name)} as ${DEFAULT_LOCALE}`, (join) =>
        join
          .onRef(`${DEFAULT_LOCALE}._document_id`, '=', `${MAIN}.id`)
          .on(`${DEFAULT_LOCALE}._locale`, '=', fallbackLocale),
      );
    }
  }

  const build: Build = {
    collation: textCollation(context, query),
    fallsBack: fallbackLocale !== undefined,
  };
  let built = select.select([
    // A field in one column, or each part of a field in several, under the
    // name of its column (ADR 0171).
    ...fields.flatMap(columnsOf).map((column) => selected(column, build).as(column.column)),
    ...(query.perspective === 'working' ? [sql.ref(`${MAIN}._version`).as('_version')] : []),
    ...publishedColumns(collection, query.perspective),
  ]);
  const { filter } = query;
  if (filter !== undefined) {
    built = built.where((expression) => translated(expression, filter, build));
  }
  // Empty values last on every key or on none (ADR 0112): an index serves
  // an order only when it is written key by key as the index is, and the
  // planner does not use the fact that an id holds no nulls.
  const withEmptyLast = query.sort.some((key) => canBeEmpty(key.field));
  for (const key of query.sort) {
    built = built.orderBy(ordered(key.field, build), (order) => {
      const directed = key.direction === 'asc' ? order.asc() : order.desc();
      return withEmptyLast ? directed.nullsLast() : directed;
    });
  }
  const { after } = query;
  if (after !== undefined) {
    const position = [...after.values, after.id];
    built = built.where((expression) => beyond(expression, query.sort, position, build));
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
  position: readonly (ScalarValue | null)[],
  build: Build,
): Expression<SqlBool> {
  // When no key can be empty and all run the same way, the position is one
  // row comparison, which an index on those keys answers by seeking to it
  // (ADR 0100, 0112). The alternatives below say the same, and make the
  // index read every entry before the position.
  const [first] = sort;
  if (
    first !== undefined &&
    sort.every((key) => !canBeEmpty(key.field) && key.direction === first.direction)
  ) {
    const values = position.map((value) => {
      if (value === null) {
        throw new TypeError('A key that cannot be empty has a value in every position.');
      }
      return value;
    });
    if (values.length !== sort.length) {
      throw new TypeError('A position has a value for every key of the sort.');
    }
    const keys = sql.join(sort.map((key) => ordered(key.field, build)));
    // Each value as its key takes one; the id is the last key of every sort.
    const at = sql.join(
      values.map((value, index) => {
        const key = sort[index];
        if (key === undefined)
          throw new TypeError('A position has a value for every key of the sort.');
        return bound(key.field, value);
      }),
    );
    return first.direction === 'asc'
      ? sql<SqlBool>`(${keys}) > (${at})`
      : sql<SqlBool>`(${keys}) < (${at})`;
  }

  const alternatives: Expression<SqlBool>[] = [];
  for (const [index, key] of sort.entries()) {
    const value = position[index];
    if (value === undefined)
      throw new TypeError('A position has a value for every key of the sort.');
    // Nothing comes after "no value" in this key: such rows differ in a later key.
    if (value === null) continue;
    const ordering = ordered(key.field, build);
    const further =
      key.direction === 'asc'
        ? sql<SqlBool>`${ordering} > ${bound(key.field, value)}`
        : sql<SqlBool>`${ordering} < ${bound(key.field, value)}`;
    alternatives.push(
      expression.and([
        ...sort.slice(0, index).map((earlier, at) => {
          const same = position[at];
          return same === null || same === undefined
            ? sql<SqlBool>`${columnOf(earlier.field, build)} IS NULL`
            : sql<SqlBool>`${ordered(earlier.field, build)} = ${bound(earlier.field, same)}`;
        }),
        canBeEmpty(key.field)
          ? sql<SqlBool>`(${further} OR ${columnOf(key.field, build)} IS NULL)`
          : further,
      ]),
    );
  }
  return expression.or(alternatives);
}

/**
 * The system columns of the published state that the working perspective
 * returns (ADR 0088): when, and of which version, for `_status`. They are
 * selected and returned, and no query can name them there: they are not on
 * the list of `readableFields`, so no filter, sort or cursor reaches them.
 *
 * In `published` there is no version counter, and `_publishedAt` is a
 * field of the query like the other system times (ADR 0100).
 */
function publishedColumns(collection: CollectionDefinition, perspective: Perspective) {
  if (!collection.drafts) return [];
  const at = instantText<string | null>(sql.ref(`${MAIN}._published_at`)).as('_published_at');
  // In `published` the time is a field of the query (ADR 0100) and is
  // selected with the others.
  return perspective === 'published'
    ? []
    : [at, sql.ref(`${MAIN}._published_version`).as('_published_version')];
}

/** The cursor of a row: the values of its sort keys, as the database returned them, and its id. */
function cursorOf(
  collection: CollectionDefinition,
  query: CheckedQuery,
  row: Readonly<Record<string, unknown>>,
): string {
  // Each of the kind of its sort field: what the row holds goes into the cursor as it is.
  const values = query.sort.slice(0, -1).map((key) => columnValue(key.field, row));
  const id = storedAs('text', row['id']);
  const cursor =
    id === null ? undefined : writeCursor({ values, id }, query.fingerprint, query.sort);
  if (cursor === undefined) {
    // A sort key is a field whose definition limits it (ADR 0081), and the
    // limits of a cursor are derived from that (ADR 0082). A row without a
    // cursor means the table holds what its definition forbids. Never a
    // page without `nextCursor`: that would say the list ends here.
    throw new TypeError(
      `A row of "${collection.name}" has a value of a sort key that its definition does not allow.`,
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

/**
 * What a statement selects for a field: the field, or each of its parts
 * when its value is held in several columns (ADR 0171).
 */
function columnsOf(field: ReadableField): readonly ReadableField[] {
  return field.parts === undefined ? [field] : [...field.parts.values()];
}

/**
 * The value a row holds in the column of a field or of a part of one, of
 * the kind the column has. A field whose value is an object has no column
 * of its own that is read: it is asked through its parts.
 */
function columnValue(
  field: ReadableField,
  row: Readonly<Record<string, unknown>>,
): ScalarValue | null {
  const { kind, isList } = readPartOf(field);
  if (isList) {
    throw new TypeError('A value that is a list is read whole, and nothing is compared with it.');
  }
  if (kind === 'object') {
    throw new TypeError('A value that is an object is read through its parts.');
  }
  if (kind === 'json') {
    throw new TypeError('A value that is JSON is read whole, and nothing is compared with it.');
  }
  return storedAs(kind, row[field.column]);
}

/**
 * The value of a field, from a row: of its column, or for a value of
 * several columns what the part of its type makes of them (ADR 0171).
 * With fallback each part was selected through the same `COALESCE`, and
 * the table holds all parts of a value or none, so a value never has the
 * amount of one locale and the currency of another.
 */
function valueOf(field: ReadableField, row: Readonly<Record<string, unknown>>): FieldValue | null {
  const { kind, parts, isList } = readPartOf(field);
  // A list as the driver gives it, held to the kind of its elements (ADR 0180).
  if (isList) {
    if (kind === 'object' || kind === 'json') {
      throw new TypeError('The elements of a list are of a kind a column holds.');
    }
    return storedListAs(kind, row[field.column]);
  }
  // Selected as text by a cast, and parsed here and nowhere else (ADR 0174).
  if (kind === 'json') {
    const text = storedAs('text', row[field.column]);
    return text === null ? null : jsonFromText(text);
  }
  const joined = parts?.joined;
  if (field.parts === undefined || joined === undefined) return columnValue(field, row);
  return joined(
    Object.fromEntries([...field.parts].map(([name, part]) => [name, columnValue(part, row)])),
  );
}

/** What the parts of one statement share. */
interface Build {
  readonly collation: Collation;
  /** Whether an empty localized field takes the value of the default locale. */
  readonly fallsBack: boolean;
}

/**
 * The value of a field in a statement: its column, in the table it lives
 * in. The name is the storage model's.
 *
 * With fallback, a localized field is the value of the requested locale
 * or, when that is empty, of the default one (ADR 0079). Everything in a
 * statement that touches a field goes through here, so what is returned,
 * what a filter tests, what a sort orders by and what a cursor is compared
 * with are one expression. For text, empty is no value or the empty
 * string: the rule `required` uses.
 *
 * The `NULLIF` is unreachable for a text since ADR 0097 (plan repository):
 * a write stores an empty text as null and the columns refuse the empty
 * string, so no test on a database can exercise it. That ADR keeps the
 * rule of 0079 as it is; a unit test pins the SQL.
 */
function columnOf(field: ReadableField, build: Build) {
  if (!field.localized) return sql`${sql.ref(`${MAIN}.${field.column}`)}`;
  const requested = sql.ref(`${LOCALE}.${field.column}`);
  if (!build.fallsBack) return sql`${requested}`;
  const fallback = sql.ref(`${DEFAULT_LOCALE}.${field.column}`);
  return readPartOf(field).emptyStringIsNoValue
    ? sql`COALESCE(NULLIF(${requested}, ${''}), ${fallback})`
    : sql`COALESCE(${requested}, ${fallback})`;
}

/** A column as it is selected: dates and times as text the database formatted. */
function selected(field: ReadableField, build: Build) {
  const column = columnOf(field, build);
  switch (readPartOf(field).selectedAs) {
    case 'asDate':
      return sql<string | null>`pg_catalog.to_char(${column}, 'YYYY-MM-DD')`;
    case 'asTime':
      return instantText(column);
    case 'asText':
      // A cast of `numeric` to text follows no setting of the session.
      return sql<string | null>`CAST(${column} AS text)`;
    case 'stored':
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
  return sql.id(icuCollationOf(locale));
}

type Collation = ReturnType<typeof sql.id>;

/**
 * Whether a row can be without a value of the field. An id and a system
 * time never are: `_publishedAt` is a field of a query in `published`
 * only, where its column is NOT NULL.
 */
function canBeEmpty(field: ReadableField): boolean {
  return readPartOf(field).canBeEmpty;
}

/**
 * What a sort orders by, and what a cursor is compared with. Text in the
 * order of the locale (ADR 0077). A slug and an option by code point, which
 * is the collation their column is declared with: no collation is named
 * for them, or the index of the column would not serve the order (ADR
 * 0100, 0112).
 */
function ordered(field: ReadableField, build: Build) {
  const column = columnOf(field, build);
  return readPartOf(field).ordersByLocale
    ? sql`${column} COLLATE ${build.collation}`
    : sql`${column}`;
}

/** A value as the pattern of LIKE takes it literally: its three special characters escaped. */
export function escapedForLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * A value a column of the field is compared with, as it stands in a
 * statement: always a parameter. For a decimal the parameter is text and
 * the statement casts it (ADR 0165); the value was checked against the
 * form and the digits of the column before it came here.
 */
function bound(field: ReadableField, value: ScalarValue) {
  switch (readPartOf(field).comparedAs) {
    case 'numeric':
      return sql`CAST(${value} AS numeric)`;
    case 'wholeNumber':
      // An amount of money: text that passed the form and the range of an
      // amount, cast to the type of its column (ADR 0168).
      return sql`CAST(${value} AS bigint)`;
    case 'bound':
      return sql`${value}`;
  }
}

/**
 * The values an operator of a list names, as one parameter: a list, under
 * a cast that says what it is a list of (ADR 0181, 0182). Beside a
 * column, in `col @> $1` and `col && $1`, PostgreSQL would give the
 * parameter the type of the column also without the cast (measured on
 * 18.7: `text[]`, oid 1009); where nothing stands beside it, it would be
 * `text`, and the list would arrive as the text of an array. The cast
 * says the type in the statement itself, so that it does not depend on
 * where the value stands. The values were checked one by one, each
 * against the kind and the rules of an element.
 */
function boundList(field: ReadableField, values: readonly ScalarValue[]) {
  const { kind, isList, comparedAs } = readPartOf(field);
  if (!isList || kind !== 'text' || comparedAs !== 'bound') {
    throw new TypeError('A list that a filter asks about is a list of texts.');
  }
  const texts = values.map((value) => {
    if (!hasKind('text', value)) {
      throw new TypeError('A value of a filter has the kind of its field.');
    }
    return value;
  });
  return sql`CAST(${texts} AS text[])`;
}

/** One comparison of a column with a bound value. */
function compared(
  field: ReadableField,
  build: Build,
  operator: Comparison,
  sent: ScalarValue,
): Expression<SqlBool> {
  const column = columnOf(field, build);
  const value = bound(field, sent);
  switch (operator) {
    case 'eq':
      return sql<SqlBool>`${column} = ${value}`;
    case 'ne':
      // Also true for a field without a value (ADR 0075).
      return sql<SqlBool>`${column} IS DISTINCT FROM ${value}`;
    case 'lt':
      return sql<SqlBool>`${column} < ${value}`;
    case 'lte':
      return sql<SqlBool>`${column} <= ${value}`;
    case 'gt':
      return sql<SqlBool>`${column} > ${value}`;
    case 'gte':
      return sql<SqlBool>`${column} >= ${value}`;
  }
}

function translated(
  expression: ExpressionBuilder<Tables, string>,
  condition: Condition,
  build: Build,
): Expression<SqlBool> {
  switch (condition.kind) {
    case 'and':
      return expression.and(
        condition.conditions.map((part) => translated(expression, part, build)),
      );
    case 'or':
      return expression.or(condition.conditions.map((part) => translated(expression, part, build)));
    case 'not':
      return expression.not(translated(expression, condition.condition, build));
    case 'compare':
      return compared(condition.field, build, condition.operator, condition.value);
    case 'in':
      return sql<SqlBool>`${columnOf(condition.field, build)} IN (${sql.join(condition.values.map((value) => bound(condition.field, value)))})`;
    case 'holds': {
      // `@>` and `&&`, which a GIN index answers; never `= ANY`, which it
      // does not (ADR 0182). Under `not` a document without a value is
      // left out, as around every operator: neither is true of no list.
      const column = columnOf(condition.field, build);
      const values = boundList(condition.field, condition.values);
      return condition.which === 'every'
        ? sql<SqlBool>`${column} @> ${values}`
        : sql<SqlBool>`${column} && ${values}`;
    }
    case 'match': {
      const escaped = escapedForLike(condition.value);
      const pattern = condition.operator === 'contains' ? `%${escaped}%` : `${escaped}%`;
      // Which letters are the same letter is ICU's to say, not the locale
      // the database was created with (ADR 0075). The escape character is
      // a parameter: a literal backslash would depend on a session setting.
      return sql<SqlBool>`(${columnOf(condition.field, build)} COLLATE ${build.collation}) ILIKE ${pattern} ESCAPE ${'\\'}`;
    }
    case 'empty': {
      const column = columnOf(condition.field, build);
      // For text, empty is no value or the empty string (ADR 0079).
      const isText = readPartOf(condition.field).emptyStringIsNoValue;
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

/** A row as a document: one entry for each field of the perspective, by its name. */
function documentOf(
  collection: CollectionDefinition,
  query: CheckedQuery,
  row: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  for (const field of query.fields.values()) {
    const value = valueOf(field, row);
    if (
      (field.type === 'id' && (!hasKind('text', value) || !UUID_AS_STORED.test(value))) ||
      (field.type === 'time' && !hasInstantForm(value))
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
    if (collection.drafts) Object.assign(document, publishedState(version, row));
  }
  return document;
}
