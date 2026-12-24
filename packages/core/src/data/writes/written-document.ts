import { UUID_AS_STORED } from '../uuid.ts';
import { type ExpressionBuilder, sql } from 'kysely';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import type { InferDocument } from '../../schema/infer-document.ts';
import type { Tables } from '../database.ts';
import { storedAs } from '../document-values.ts';
import type { FieldValue } from '../value-kind.ts';
import { hasInstantForm } from '../instant.ts';
import { instantText } from '../instant-sql.ts';
import { withDataPart } from '../field-types/data-parts.ts';
import { columnName } from '../migrations/database-names.ts';

/** The schema of the working state (plan repository, ADR 0026). Always written out. */
export const WORKING = 'content';

/** The system fields of a document, as the API names them (plan repository, ADR 0062). */
export interface SystemFields {
  readonly id: string;
  /** Incremented on every save. The ETag of REST and the `version` of GraphQL. */
  readonly _version: number;
  /** ISO 8601, in UTC, in milliseconds: exactly what the database holds (ADR 0069). */
  readonly _createdAt: string;
  /** ISO 8601, in UTC, in milliseconds: exactly what the database holds (ADR 0069). */
  readonly _updatedAt: string;
}

/**
 * How the working state of a document relates to the published one (plan
 * repository, ADR 0084, 0088). **Exactly these three values, for good:**
 * approval and scheduling are values of their own when they arrive.
 */
export type DocumentStatus = 'draft' | 'published' | 'changed';

/** What a document in the working state says about its published state (ADR 0088). */
export interface PublishedState {
  /** `draft`: not published. `published`: as it is now. `changed`: saved since. */
  readonly _status: DocumentStatus;
  /** When it was last published, like the other times; `null` for a draft. */
  readonly _publishedAt: string | null;
}

/**
 * The published state, for a collection with drafts; nothing for one
 * without. A collection whose type does not say may have it.
 */
export type PublishedStateOf<Collection extends CollectionDefinition> =
  Collection extends CollectionDefinition<string, infer Drafts>
    ? [Drafts] extends [true]
      ? PublishedState
      : [Drafts] extends [false]
        ? unknown
        : Partial<PublishedState>
    : never;

/**
 * A document in the working state, in one locale: what a write returns and
 * what a read of `working` returns. One shape for both.
 */
export type WrittenDocument<Collection extends CollectionDefinition> = SystemFields &
  PublishedStateOf<Collection> &
  Omit<InferDocument<Collection>, 'id'>;

/**
 * The values of a write as columns, for the main table and for the table of
 * the locale. Names come from the definition, which passed the config
 * validator; a value is never a name.
 */
export function columnsOf(
  collection: CollectionDefinition,
  values: ReadonlyMap<string, unknown>,
): { main: Record<string, unknown>; localized: Record<string, unknown> } {
  const main: Record<string, unknown> = {};
  const localized: Record<string, unknown> = {};
  for (const [name, value] of values) {
    const target = collection.fields[name]?.localized === true ? localized : main;
    target[columnName(name)] = value;
  }
  return { main, localized };
}

/**
 * The system columns a write reads back from the row it wrote.
 *
 * A time is formatted by the database, in UTC and in milliseconds, which is
 * all the column holds (ADR 0069). The driver would read it through the
 * `DateStyle` and the time zone of the session, which a role or a database
 * can change; with another `DateStyle` it cannot read it at all.
 */
export function systemColumns(expression: ExpressionBuilder<Tables, string>) {
  return [
    expression.ref('id').as('id'),
    expression.ref('_version').as('_version'),
    time(expression, '_created_at'),
    time(expression, '_updated_at'),
  ];
}

/**
 * The two columns of the working row that say what is published (ADR
 * 0084), read back with the system columns in a collection with drafts.
 */
export function publishedStateColumns(expression: ExpressionBuilder<Tables, string>) {
  return [
    expression.ref('_published_version').as('_published_version'),
    instantText<string | null>(expression.ref('_published_at')).as('_published_at'),
  ];
}

function time(expression: ExpressionBuilder<Tables, string>, column: string) {
  return instantText(expression.ref(column)).as(column);
}

/**
 * The system fields, from the row the statement returned. They are the
 * database's: its clock and its counter, never those of this process.
 */
export function systemFields(row: Readonly<Record<string, unknown>>): SystemFields {
  const id = row['id'];
  const version = row['_version'];
  const createdAt = row['_created_at'];
  const updatedAt = row['_updated_at'];
  if (
    typeof id !== 'string' ||
    !UUID_AS_STORED.test(id) ||
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    typeof createdAt !== 'string' ||
    !hasInstantForm(createdAt) ||
    typeof updatedAt !== 'string' ||
    !hasInstantForm(updatedAt)
  ) {
    throw new TypeError('The database returned system columns that are not what a document has.');
  }
  return { id, _version: version, _createdAt: createdAt, _updatedAt: updatedAt };
}

/**
 * The status of a document, from the two columns of its working row and
 * its version (ADR 0084): a draft has neither, and it is `changed` when
 * the version that is published is not the one it has now.
 *
 * @throws TypeError when the row holds one of the two without the other, which only publish and unpublish write, together
 */
export function publishedState(
  version: number,
  row: Readonly<Record<string, unknown>>,
): PublishedState {
  const publishedVersion = row['_published_version'] ?? null;
  const publishedAt = row['_published_at'] ?? null;
  if (publishedVersion === null && publishedAt === null) {
    return { _status: 'draft', _publishedAt: null };
  }
  if (
    typeof publishedVersion !== 'number' ||
    !Number.isInteger(publishedVersion) ||
    publishedVersion > version ||
    typeof publishedAt !== 'string' ||
    !hasInstantForm(publishedAt)
  ) {
    throw new TypeError('The database returned system columns that are not what a document has.');
  }
  return {
    _status: publishedVersion === version ? 'published' : 'changed',
    _publishedAt: publishedAt,
  };
}

/**
 * How the column of a field is read, so that the value comes back as the
 * text a write takes.
 *
 * A date and a time are formatted by the database (#32). The driver would
 * make a date a JavaScript date at local midnight, and a cast to text
 * follows the `DateStyle` of the session; the pool refuses both.
 */
export function readColumn(
  expression: ExpressionBuilder<Tables, string>,
  field: FieldDefinition,
  column: string,
) {
  // The same word a read goes by (`selectedAs` of the part of the type),
  // so a write and a read return one text for one value.
  switch (withDataPart(field, (part) => part.read.selectedAs)) {
    case 'asDate':
      return sql<string | null>`pg_catalog.to_char(${expression.ref(column)}, 'YYYY-MM-DD')`.as(
        column,
      );
    case 'asTime':
      return instantText<string | null>(expression.ref(column)).as(column);
    case 'asText':
      return sql<string | null>`CAST(${expression.ref(column)} AS text)`.as(column);
    case 'stored':
      return expression.ref(column).as(column);
  }
}

/**
 * The columns of the fields of a collection in one of its two tables, as a
 * write reads them back from the row it wrote.
 *
 * A write returns what the database holds, never what was sent: a column
 * can hold another text of the same value than the one it was given (a
 * decimal sent as `2.5` is `2.50` in `numeric(6,2)`), and what a write
 * returns is, byte for byte, what a read of the document returns after it.
 */
export function fieldColumns(
  expression: ExpressionBuilder<Tables, string>,
  collection: CollectionDefinition,
  localized: boolean,
) {
  // Names come from the definition, which passed the config validator.
  return Object.entries(collection.fields)
    .filter(([, field]) => (field.localized === true) === localized)
    .map(([name, field]) => readColumn(expression, field, columnName(name)));
}

/**
 * The value of every field of a collection, from the two rows a write read
 * back, each of the kind its field has. A locale that was never written
 * has no row, and its fields no value.
 *
 * @throws TypeError when a row holds another kind than its field has: a fault of the program
 */
export function fieldValues(
  collection: CollectionDefinition,
  main: Readonly<Record<string, unknown>>,
  locale: Readonly<Record<string, unknown>>,
): Record<string, FieldValue | null> {
  return Object.fromEntries(
    Object.entries(collection.fields).map(([name, field]) => [
      name,
      withDataPart(field, (part) =>
        storedAs(part.kind, (field.localized === true ? locale : main)[columnName(name)]),
      ),
    ]),
  );
}
