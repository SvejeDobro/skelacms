import { UUID_AS_STORED } from '../uuid.ts';
import { type ExpressionBuilder, sql } from 'kysely';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import type { InferDocument } from '../../schema/infer-document.ts';
import type { Tables } from '../database.ts';
import { storedAs, storedListAs } from '../document-values.ts';
import {
  type FieldValue,
  hasKind,
  type JsonValue,
  type ListValue,
  type ScalarKind,
  type ValueKind,
} from '../value-kind.ts';
import { hasInstantForm } from '../instant.ts';
import { jsonFromText, jsonText } from '../json-value.ts';
import { instantText } from '../instant-sql.ts';
import { withDataPart } from '../field-types/data-parts.ts';
import { columnName, furtherColumnName } from '../migrations/database-names.ts';
import type { ReadPart } from '../reads/read-part.ts';
import { READ_PARTS } from '../reads/read-parts.ts';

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
    const field = collection.fields[name];
    const target = field?.localized === true ? localized : main;
    const column = columnName(name);
    if (field === undefined) {
      target[column] = value;
      continue;
    }
    // A value of several columns is split by the part of its type, and
    // `null` clears every column of the field (ADR 0171).
    Object.assign(
      target,
      withDataPart<Record<string, unknown>>(field, (part, one) => {
        if (part.members === undefined) {
          // A list is given to the statement as a list, under a cast that
          // says what it is a list of (ADR 0181).
          if (part.listOf(one) !== undefined) {
            return { [column]: hasKind('list', value) ? listAsBound(part.kind, value) : value };
          }
          // JSON is given to the statement as its text and cast there: the
          // driver would make a list a PostgreSQL array (ADR 0174).
          if (part.kind === 'json') {
            return { [column]: hasKind('json', value) ? jsonAsBound(value) : value };
          }
          return { [column]: value };
        }
        const columns = columnsOfField(name, field);
        if (value === null) {
          return Object.fromEntries(columns.map((one) => [one.column, null]));
        }
        if (!hasKind(part.kind, value)) {
          throw new TypeError('A value that is written has the kind of its field.');
        }
        const members = part.members.split(value);
        return Object.fromEntries(
          columns.map((one) => [one.column, one.member === null ? null : members[one.member]]),
        );
      }),
    );
  }
  return { main, localized };
}

/**
 * A list as a statement is given it: one parameter, a list, cast to the
 * type of its column (plan repository, ADR 0181). In an INSERT and in
 * the SET of an UPDATE PostgreSQL would take the type of the parameter
 * from the column also without the cast (measured: every test on a
 * database passes without it); the cast says the type in the statement
 * itself, so that it does not depend on where the value stands, as in a
 * filter. The driver writes the array and quotes each element. **Every element is of the kind, here
 * too:** the driver would make a text of a number, and a second dimension
 * of a list.
 */
function listAsBound(kind: ValueKind, value: ListValue) {
  if (kind !== 'text') {
    throw new TypeError('A list that is written is a list of texts.');
  }
  if (value.length === 0 || !value.every((element) => hasKind('text', element))) {
    throw new TypeError('A value that is written has the kind of its field.');
  }
  return sql`CAST(${[...value]} AS text[])`;
}

/** A value that is JSON as a statement is given it: its text, cast to the type of the column. */
function jsonAsBound(value: JsonValue) {
  return sql`CAST(${jsonText(value)} AS jsonb)`;
}

/** One column of a field: its name, and how the value in it is read. */
export interface FieldColumn {
  readonly column: string;
  /** The member of the value the column holds, or null when the column holds the value itself. */
  readonly member: string | null;
  /** The kind of what the statement reads from the column. */
  readonly kind: ScalarKind;
  /** Whether that is the JSON text of the value, which is parsed where it is read (ADR 0174). */
  readonly isJsonText: boolean;
  /** Whether the column holds a list of values of the kind (ADR 0180). */
  readonly isList: boolean;
  readonly selectedAs: ReadPart<ScalarKind>['selectedAs'];
}

/**
 * The columns of a field, from the part of its type: one, or for a value
 * that is held in several, one for each member (plan repository,
 * ADR 0171). **Everything outside a query that reads or writes a field
 * takes its columns from here:** a write, what a write reads back, and
 * what a publish reads.
 */
export function columnsOfField(name: string, field: FieldDefinition): readonly FieldColumn[] {
  const first = columnName(name);
  return withDataPart<readonly FieldColumn[]>(field, (part, one) => {
    if (part.members === undefined) {
      const isList = part.listOf(one) !== undefined;
      if (part.kind === 'object') {
        throw new TypeError('A type whose value is an object says the members of the value.');
      }
      const { selectedAs } = part.read;
      // JSON is read as its text, and parsed where the value is made (ADR 0174).
      if (part.kind === 'json') {
        return [
          { column: first, member: null, kind: 'text', isJsonText: true, isList, selectedAs },
        ];
      }
      return [
        { column: first, member: null, kind: part.kind, isJsonText: false, isList, selectedAs },
      ];
    }
    return part.members.list.map((member) => {
      const read = READ_PARTS[member.type];
      return {
        column: member.suffix === null ? first : furtherColumnName(first, member.suffix),
        member: member.name,
        kind: read.kind,
        isJsonText: false,
        isList: false,
        selectedAs: read.selectedAs,
      };
    });
  });
}

/**
 * The value of a field, from a row that holds its columns: the value of
 * its column, or what the part of its type makes of the columns of its
 * members.
 *
 * @throws TypeError when a column holds another kind than it has, or when a row holds some members of a value and not the others: faults of the program, never passed on
 */
export function fieldValue(
  name: string,
  field: FieldDefinition,
  row: Readonly<Record<string, unknown>>,
): FieldValue | null {
  const columns = columnsOfField(name, field);
  const [only] = columns;
  if (only?.member === null) {
    if (only.isList) return storedListAs(only.kind, row[only.column]);
    if (!only.isJsonText) return storedAs(only.kind, row[only.column]);
    const text = storedAs('text', row[only.column]);
    return text === null ? null : jsonFromText(text);
  }
  const joined = withDataPart(field, (part) => part.read.parts?.joined);
  if (joined === undefined) {
    throw new TypeError('A type whose value is held in several columns says how they are joined.');
  }
  return joined(
    Object.fromEntries(
      columns.map((one) => [one.member ?? '', storedAs(one.kind, row[one.column])]),
    ),
  );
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
 * How a column of a field is read, so that the value comes back as the
 * text a write takes.
 *
 * A date and a time are formatted by the database (#32). The driver would
 * make a date a JavaScript date at local midnight, and a cast to text
 * follows the `DateStyle` of the session; the pool refuses both.
 */
export function readColumn(
  expression: ExpressionBuilder<Tables, string>,
  { column, selectedAs }: FieldColumn,
) {
  // The same word a read goes by (`selectedAs` of the part of the type,
  // or of the part of a value), so a write and a read return one text for
  // one value.
  switch (selectedAs) {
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
    .flatMap(([name, field]) => columnsOfField(name, field))
    .map((column) => readColumn(expression, column));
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
      fieldValue(name, field, field.localized === true ? locale : main),
    ]),
  );
}
