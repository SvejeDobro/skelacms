import { escapeIdentifier, escapeLiteral } from 'pg';

import { decimalWithScale, fitsNumeric, isDecimal } from '../decimal.ts';
import { isInstant } from '../instant.ts';
import type { MadePublic, StorageOperation } from './diff-storage.ts';
import type { ColumnDefault, GrantedRole, StorageColumn, StorageConstraint, StorageIndex, StorageSchema, StorageTable, StorageView, TablePrivilege } from './storage-model.ts';
import { decimalsOfCheck, isNumericColumnType, numericOf, type CheckRule, type ColumnCarry, type ColumnCollation, type ColumnType, type PlainColumnType } from './storage-column.ts';

// SQL from the operations of a migration (plan repository, ADR 0050, 0053).
//
// Three rules hold for every line this file writes:
//
// 1. A name is written only through identifier(), which is the driver's
//    escapeIdentifier. Names of collections and fields are restricted long
//    before they get here (ADR 0042); they are quoted all the same.
// 2. A value is written only through escapeLiteral, or is a whole number.
// 3. Everything else is text from this file: keywords, types, defaults and
//    privileges come from fixed lists, never from a model.
//
// Schemas are always written out (ADR 0026), also for functions and
// collations: the runner has an empty search_path.

const identifier = escapeIdentifier;

/** The slug format of ADR 0053: lowercase ASCII letters, digits and single hyphens. */
export const SLUG_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';

const TYPES: Readonly<Record<PlainColumnType, string>> = {
  uuid: 'uuid',
  text: 'text',
  date: 'date',
  integer: 'integer',
  bigint: 'bigint',
  boolean: 'boolean',
  'timestamptz(3)': 'timestamp(3) with time zone',
  jsonb: 'jsonb',
  'text[]': 'text[]',
};

/**
 * A column type as SQL. A `numeric` is written from its two whole numbers,
 * read from the type by the one function that knows its form and its
 * limits; nothing of the text of a model reaches the statement.
 */
function typeSql(type: ColumnType): string {
  if (!isNumericColumnType(type)) return TYPES[type];
  const numeric = numericOf(type);
  if (numeric === undefined) {
    throw new TypeError('A numeric column has a precision from 1 to 38 and a scale from 0 to it.');
  }
  return `numeric(${numeric.precision},${numeric.scale})`;
}

const DEFAULTS: Readonly<Record<ColumnDefault, string>> = {
  uuidv7: 'pg_catalog.uuidv7()',
};

/**
 * How the values of a column are carried into another type (ADR 0183),
 * each from the name of the column, written as an identifier.
 *
 * `listOfOne`: the `CASE` is needed. `ARRAY[NULL::text]` is not NULL, it
 * is a list of one NULL, which the rule of a list refuses: without the
 * `CASE` the migration would fail on every row that has no value.
 */
const CARRIES: Readonly<Record<ColumnCarry, (column: string) => string>> = {
  listOfOne: (column) => `CASE WHEN ${column} IS NULL THEN NULL ELSE ARRAY[${column}] END`,
};

/** Written with its schema: the runner has an empty search_path. */
const COLLATIONS: Readonly<Record<ColumnCollation, string>> = {
  C: 'pg_catalog."C"',
};

const PRIVILEGES: Readonly<Record<TablePrivilege, string>> = {
  select: 'SELECT',
  insert: 'INSERT',
  update: 'UPDATE',
  delete: 'DELETE',
};

/**
 * The placeholders for the roles of the installation (ADR 0051). The runner
 * replaces them with the recorded names, quoted as identifiers.
 */
const ROLE_PLACEHOLDERS: Readonly<Record<GrantedRole, string>> = {
  admin: '{{skelacms:admin}}',
  delivery: '{{skelacms:delivery}}',
};

const qualified = (schema: StorageSchema, name: string): string =>
  `${identifier(schema)}.${identifier(name)}`;

const list = (names: readonly string[]): string => names.map(identifier).join(', ');

function columnSql(column: StorageColumn): string {
  const parts = [identifier(column.name), typeSql(column.type)];
  if (column.collation !== null) parts.push(`COLLATE ${COLLATIONS[column.collation]}`);
  if (column.default !== null) parts.push(`DEFAULT ${DEFAULTS[column.default]}`);
  if (!column.isNullable) parts.push('NOT NULL');
  return parts.join(' ');
}

function constraintSql(
  schema: StorageSchema,
  constraint: StorageConstraint,
  decimals: number | undefined,
): string {
  const name = `CONSTRAINT ${identifier(constraint.name)}`;
  switch (constraint.kind) {
    case 'primaryKey':
      return `${name} PRIMARY KEY (${list(constraint.columns)})`;
    case 'unique':
      return `${name} UNIQUE (${list(constraint.columns)})`;
    case 'foreignKey':
      return `${name} FOREIGN KEY (${list(constraint.columns)}) REFERENCES ${qualified(schema, constraint.referencedTable)} (${list(constraint.referencedColumns)}) ON DELETE CASCADE`;
    case 'check':
      break;
  }

  return `${name} CHECK (${checkExpressionSql(constraint.check, decimals)})`;
}

/**
 * What a CHECK holds a row to, as SQL: the text between the brackets of
 * the constraint. The runner writes the query that finds the rows a rule
 * refuses from this same text (plan repository, ADR 0158).
 *
 * `decimals` is for the limits of a decimal alone: the digits after the
 * point of their column, with which each limit is written (ADR 0165).
 */
export function checkExpressionSql(check: CheckRule, decimals?: number): string {
  if (check.rule === 'together') {
    // "a IS NULL" is the same for every column: all empty or none (ADR 0156).
    const [first, ...others] = check.columns;
    if (first === undefined || others.length === 0) {
      throw new TypeError('Columns that are set together are two or more.');
    }
    const pairs = others.map(
      (other) => `(${identifier(first)} IS NULL) = (${identifier(other)} IS NULL)`,
    );
    return pairs.join(' AND ');
  }
  const column = identifier(check.column);
  switch (check.rule) {
    case 'maxLength':
      if (!Number.isSafeInteger(check.max) || check.max < 0) {
        throw new TypeError(`A length in SQL is a whole number, 0 or more. Got ${check.max}.`);
      }
      // char_length counts code points, as the validator does (ADR 0042).
      return `pg_catalog.char_length(${column}) <= ${check.max}`;
    case 'slugFormat':
      // The "C" collation: a to z means the 26 ASCII letters in every database.
      return `(${column} COLLATE pg_catalog."C") ~ ${escapeLiteral(SLUG_PATTERN)}`;
    case 'notEmpty':
      return `${column} <> ''`;
    case 'jsonTop':
      // Alphabetical, as PostgreSQL gives the list back. The JSON null has the type 'null' and is refused.
      return `pg_catalog.jsonb_typeof(${column}) IN ('array', 'object')`;
    case 'oneOf':
      return `${column} IN (${check.values.map((value) => escapeLiteral(value)).join(', ')})`;
    case 'listOf':
      // `<@`, never `= ANY`: contained-in is what a NULL element fails too (ADR 0181).
      if (check.values.length === 0) {
        throw new TypeError('A list in SQL is of one value or more.');
      }
      return `${column} <@ ARRAY[${check.values.map((value) => escapeLiteral(value)).join(', ')}]::text[]`;
    case 'listShape':
      // cardinality refuses '{}', whose array_ndims is NULL and would pass.
      return `pg_catalog.cardinality(${column}) > 0 AND pg_catalog.array_ndims(${column}) = 1 AND pg_catalog.array_lower(${column}, 1) = 1`;
    case 'range': {
      const limits = [
        check.min === undefined ? undefined : `${column} >= ${wholeNumber(check.min)}`,
        check.max === undefined ? undefined : `${column} <= ${wholeNumber(check.max)}`,
      ].filter((limit) => limit !== undefined);
      if (limits.length === 0) throw new TypeError('A range in SQL has at least one limit.');
      return limits.join(' AND ');
    }
    case 'instantRange': {
      const limits = [
        check.min === undefined ? undefined : `${column} >= ${instantLiteral(check.min)}`,
        check.max === undefined ? undefined : `${column} <= ${instantLiteral(check.max)}`,
      ].filter((limit) => limit !== undefined);
      if (limits.length === 0) throw new TypeError('A range in SQL has at least one limit.');
      return limits.join(' AND ');
    }
    case 'decimalRange': {
      if (decimals === undefined) {
        throw new TypeError('The limits of a decimal are written with the scale of their column.');
      }
      const limits = [
        check.min === undefined ? undefined : `${column} >= ${decimalLiteral(check.min, decimals)}`,
        check.max === undefined ? undefined : `${column} <= ${decimalLiteral(check.max, decimals)}`,
      ].filter((limit) => limit !== undefined);
      if (limits.length === 0) throw new TypeError('A range in SQL has at least one limit.');
      return limits.join(' AND ');
    }
  }
}

/**
 * A decimal as a literal of SQL, with exactly the digits after the point
 * that its column has (plan repository, ADR 0165). Checked to be a decimal
 * of at most 38 digits before it is written, and written through
 * `escapeLiteral` all the same.
 */
function decimalLiteral(decimal: string, decimals: number): string {
  if (!isDecimal(decimal) || !fitsNumeric(decimal, { precision: 38, scale: decimals })) {
    throw new TypeError('A limit of a decimal in SQL is a decimal that fits its column.');
  }
  return `${escapeLiteral(decimalWithScale(decimal, decimals))}::numeric`;
}

/**
 * An instant as a literal of SQL (plan repository, ADR 0160): the date, a
 * space, the time and `+00`, which is how a session in UTC with the ISO
 * date style prints it back, but for the zeros at the end of the fraction.
 * Every session of ours is such a session, so the literal means the same
 * moment wherever it is read. Checked to be an instant before it is
 * written, and written through `escapeLiteral` all the same.
 */
function instantLiteral(instant: string): string {
  if (!isInstant(instant)) throw new TypeError('A limit of a time in SQL is an instant.');
  return `${escapeLiteral(`${instant.slice(0, 10)} ${instant.slice(11, 23)}+00`)}::timestamptz`;
}

/** A whole number as SQL writes it. Digits and a sign, from a number: never text from anywhere. */
function wholeNumber(value: number): string {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`A limit in SQL is a whole number. Got ${value}.`);
  }
  return String(value);
}

function indexSql(schema: StorageSchema, table: string, index: StorageIndex): string {
  if (index.method === 'gin') {
    // The default operator class of the column type, by saying none (ADR 0182).
    if (index.isUnique || index.order !== 'ascending') {
      throw new TypeError('A GIN index is not unique and has no order.');
    }
    return `CREATE INDEX ${identifier(index.name)} ON ${qualified(schema, table)} USING gin (${list(index.columns)});`;
  }
  // The collation of an index is that of its columns: nothing is named here.
  const keys =
    index.order === 'ascending'
      ? list(index.columns)
      : index.columns.map((column) => `${identifier(column)} DESC NULLS LAST`).join(', ');
  return `CREATE ${index.isUnique ? 'UNIQUE ' : ''}INDEX ${identifier(index.name)} ON ${qualified(schema, table)} (${keys});`;
}

function createTableSql(table: StorageTable): string[] {
  const lines = [
    ...table.columns.map(columnSql),
    ...table.constraints.map((constraint) =>
      constraintSql(
        table.schema,
        constraint,
        constraint.kind === 'check' ? decimalsOfCheck(table.columns, constraint.check) : undefined,
      ),
    ),
  ];
  const name = qualified(table.schema, table.name);
  return [
    `CREATE TABLE ${name} (\n${lines.map((line) => `  ${line}`).join(',\n')}\n);`,
    ...table.indexes.map((index) => indexSql(table.schema, table.name, index)),
    // Nothing is granted by default: every table is granted here (ADR 0046).
    ...table.grants.map(
      (grant) =>
        `GRANT ${grant.privileges.map((privilege) => PRIVILEGES[privilege]).join(', ')} ON TABLE ${name} TO ${ROLE_PLACEHOLDERS[grant.role]};`,
    ),
  ];
}

/**
 * A comment line. A name inside it is data too: a line break in a name
 * would end the comment and start a statement. Only printable ASCII gets through.
 */
function comment(text: string): string {
  return `-- ${printable(text)}`;
}

/** A text with everything that is not printable ASCII replaced. */
function printable(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '?');
}

function operationSql(operation: StorageOperation): string[] {
  switch (operation.kind) {
    case 'renameTable':
      return [
        `ALTER TABLE ${qualified(operation.schema, operation.from)} RENAME TO ${identifier(operation.to)};`,
      ];
    case 'renameColumn':
      return [
        `ALTER TABLE ${qualified(operation.schema, operation.table)} RENAME COLUMN ${identifier(operation.from)} TO ${identifier(operation.to)};`,
      ];
    case 'dropConstraint':
      return [
        `ALTER TABLE ${qualified(operation.schema, operation.table)} DROP CONSTRAINT ${identifier(operation.name)};`,
      ];
    case 'dropIndex':
      return [`DROP INDEX ${qualified(operation.schema, operation.name)};`];
    case 'dropColumn':
      return [
        `${comment(`Destructive: drops the column ${operation.column} of ${operation.schema}.${operation.table}. Retired: ${operation.retiredId}.`)}\nALTER TABLE ${qualified(operation.schema, operation.table)} DROP COLUMN ${identifier(operation.column)};`,
      ];
    case 'dropTable':
      return [
        `${comment(`Destructive: drops the table ${operation.schema}.${operation.table}. Retired: ${operation.retiredIds.join(', ')}.`)}\nDROP TABLE ${qualified(operation.schema, operation.table)};`,
      ];
    case 'createTable':
      return createTableSql(operation.table);
    case 'addColumn':
      return [
        `ALTER TABLE ${qualified(operation.schema, operation.table)} ADD COLUMN ${columnSql(operation.column)};`,
      ];
    case 'addConstraint':
      return [
        `ALTER TABLE ${qualified(operation.schema, operation.table)} ADD ${constraintSql(operation.schema, operation.constraint, operation.decimals)};`,
      ];
    case 'changeColumnType': {
      const head = `ALTER TABLE ${qualified(operation.schema, operation.table)} ALTER COLUMN ${identifier(operation.column)} TYPE ${typeSql(operation.to)}`;
      // No USING: the change is one the type of the field calls safe, so
      // every value is cast to the same number (ADR 0164).
      if (operation.using === undefined) return [`${head};`];
      // Every value is carried into another shape, by an expression of a
      // fixed list (ADR 0183). The collation is named: without it the
      // column would get that of its new type.
      const collation =
        operation.collation === undefined ? '' : ` COLLATE ${COLLATIONS[operation.collation]}`;
      if (!Object.hasOwn(CARRIES, operation.using)) {
        throw new TypeError('The values of a column are carried by an expression of the list.');
      }
      return [`${head}${collation} USING ${CARRIES[operation.using](identifier(operation.column))};`];
    }
    case 'createIndex':
      return [indexSql(operation.schema, operation.table, operation.index)];
    case 'dropView':
      // Without CASCADE and without IF EXISTS (ADR 0188): what an operator
      // built on the view stops the migration, and is never dropped with it.
      return [`DROP VIEW ${qualified(operation.schema, operation.name)};`];
    case 'createView':
      return createViewSql(operation.view);
  }
}

/**
 * A view and its grant (plan repository, ADR 0187). **These two statements
 * are the only form a view is ever written in:** named columns of one
 * table of `content`, under their own names. No `*`, no other name for a
 * column, no expression, no `WHERE`, no join and no option; `SELECT` to
 * the delivery role and nothing to anyone else.
 */
function createViewSql(view: StorageView): string[] {
  if (view.columns.length === 0) throw new TypeError('A view returns one column or more.');
  const name = qualified(view.schema, view.name);
  return [
    `CREATE VIEW ${name} AS SELECT ${list(view.columns.map((column) => column.name))} FROM ${qualified('content', view.table)};`,
    ...view.grants.map(
      (grant) => `GRANT SELECT ON TABLE ${name} TO ${ROLE_PLACEHOLDERS[grant.role]};`,
    ),
  ];
}

/**
 * What a migration makes public, one sentence each (plan repository, ADR
 * 0188): the comment at the top of the SQL, and what the command that
 * writes the migration prints. A name in it is data: only printable ASCII
 * gets through, as in every comment.
 */
export function publicSentences(madePublic: readonly MadePublic[]): string[] {
  return madePublic.map((made) =>
    printable(
      made.kind === 'rows'
        ? `Public from this migration on: every row of ${made.table}, through ${made.view}, with the columns ${made.columns.join(', ')}.`
        : `Public from this migration on: the column ${made.column} of ${made.table}, through ${made.view}, in every row.`,
    ),
  );
}

/**
 * The SQL of a migration, without its header: one statement per paragraph,
 * in the order of the operations. Empty for no operations.
 *
 * Roles appear as the placeholders of ADR 0051, so the text is the same for
 * every installation and cannot be run before the runner fills them in.
 *
 * @param madePublic what the operations make public that was there before
 *   (ADR 0188): each is a comment line in the first paragraph
 */
export function renderMigrationSql(
  operations: readonly StorageOperation[],
  madePublic: readonly MadePublic[] = [],
): string {
  const statements = operations.flatMap(operationSql);
  if (statements.length === 0) return '';
  const notes = publicSentences(madePublic).map(comment);
  return `${[...(notes.length === 0 ? [] : [notes.join('\n')]), ...statements].join('\n\n')}\n`;
}
