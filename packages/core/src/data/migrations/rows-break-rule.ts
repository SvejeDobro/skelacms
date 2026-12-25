import { escapeIdentifier } from 'pg';

import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { quoteList } from '../../schema/validation/quote-list.ts';
import { checkExpressionSql } from './migration-sql.ts';
import { type CheckRule, checkColumns, decimalsOfCheck } from './storage-column.ts';
import { isLocaleTable, type StorageModel, type StorageTable } from './storage-model.ts';

// A migration that the rows of a table refuse (plan repository, ADR 0158):
// a shorter length where a longer text exists, a unique index over rows
// that hold duplicates. The driver says which row: its DETAIL quotes the
// values of the key. Nothing the driver said is passed on, not its message
// either. Everything here is said from the model of the migration.

/** SQLSTATE of a row that a CHECK refuses. */
const CHECK_VIOLATION = '23514';
/** SQLSTATE of rows that a unique index or constraint refuses. */
const UNIQUE_VIOLATION = '23505';

/** A rule a migration adds or changes, with the table it is on. */
interface Rule {
  readonly table: StorageTable;
  readonly name: string;
  readonly columns: readonly string[];
  /** The rule of a CHECK, or nothing for a unique index or constraint. */
  readonly check?: CheckRule;
  /** For the limits of a decimal, the digits after the point the rule is written with. */
  readonly decimals?: number | undefined;
}

/**
 * A rule as the database names its table and its columns **once the
 * migration is rolled back**, which is when anyone reads the error and
 * runs its query: by the model before the migration. A migration may
 * rename a field or a collection and bring a rule on it at once; the
 * names of the model after it are then names the database does not have.
 *
 * Nothing when the table or one of the columns is not in the model
 * before: no query can find rows by a column that is not there.
 */
function asItIsNow(rule: Rule, before: StorageModel): Rule | undefined {
  const table = before.tables.find(
    (other) => other.schema === rule.table.schema && other.key === rule.table.key,
  );
  if (table === undefined) return undefined;
  const renamed = new Map<string, string>();
  for (const name of rule.columns) {
    const key = rule.table.columns.find((column) => column.name === name)?.key;
    const earlier = table.columns.find((column) => column.key === key)?.name;
    if (key === undefined || earlier === undefined) return undefined;
    renamed.set(name, earlier);
  }
  const now = (name: string): string => renamed.get(name) ?? name;
  const check =
    rule.check === undefined
      ? undefined
      : rule.check.rule === 'together'
        ? { ...rule.check, columns: rule.check.columns.map(now) }
        : { ...rule.check, column: now(rule.check.column) };
  return {
    table,
    name: rule.name,
    columns: rule.columns.map(now),
    ...(check === undefined ? {} : { check }),
    // The digits of a decimal limit are those of the rule, which is of the model after.
    ...(rule.check === undefined
      ? {}
      : { decimals: decimalsOfCheck(rule.table.columns, rule.check) }),
  };
}

/**
 * The rules of one kind that the migration adds or changes: those of the
 * model after it that the model before it does not hold word for word.
 *
 * The runner sends a migration as one text, so "the statement that was
 * running" is narrowed to this: what this migration itself brings. A rule
 * that was in the database before is not among them, whatever a
 * hand-written statement of the file did to break it.
 */
function rulesOf(before: StorageModel, after: StorageModel, state: string): Rule[] {
  const rules: Rule[] = [];
  for (const table of after.tables) {
    const earlier = before.tables.find(
      (other) => other.schema === table.schema && other.key === table.key,
    );
    const had = (kind: string, entry: unknown): boolean =>
      (kind === 'index' ? (earlier?.indexes ?? []) : (earlier?.constraints ?? [])).some(
        (other) => JSON.stringify(other) === JSON.stringify(entry),
      );
    if (state === CHECK_VIOLATION) {
      for (const constraint of table.constraints) {
        if (constraint.kind !== 'check' || had('constraint', constraint)) continue;
        rules.push({
          table,
          name: constraint.name,
          columns: checkColumns(constraint.check),
          check: constraint.check,
        });
      }
    } else {
      for (const constraint of table.constraints) {
        if (constraint.kind !== 'unique' && constraint.kind !== 'primaryKey') continue;
        if (had('constraint', constraint)) continue;
        rules.push({ table, name: constraint.name, columns: constraint.columns });
      }
      for (const index of table.indexes) {
        if (!index.isUnique || had('index', index)) continue;
        rules.push({ table, name: index.name, columns: index.columns });
      }
    }
  }
  return rules;
}

/** The rule of a CHECK in words. The options and limits are those of the definition. */
function inWords(check: CheckRule): string {
  switch (check.rule) {
    case 'maxLength':
      return `at most ${check.max} characters`;
    case 'slugFormat':
      return 'the form of a slug: lowercase letters and digits, in groups joined by single hyphens';
    case 'notEmpty':
      return 'never the empty text';
    case 'jsonTop':
      return 'a JSON object or a JSON list';
    case 'oneOf':
      return `one of ${quoteList(check.values)}`;
    case 'listOf':
      return `a list made only of ${quoteList(check.values)}`;
    case 'listShape':
      return 'a list of one dimension, counted from 1, with at least one element';
    case 'range':
      return [
        check.min === undefined ? undefined : `at least ${check.min}`,
        check.max === undefined ? undefined : `at most ${check.max}`,
      ]
        .filter((limit) => limit !== undefined)
        .join(' and ');
    case 'instantRange':
      return [
        check.min === undefined ? undefined : `not before ${check.min}`,
        check.max === undefined ? undefined : `not after ${check.max}`,
      ]
        .filter((limit) => limit !== undefined)
        .join(' and ');
    case 'decimalRange':
      return [
        check.min === undefined ? undefined : `at least ${check.min}`,
        check.max === undefined ? undefined : `at most ${check.max}`,
      ]
        .filter((limit) => limit !== undefined)
        .join(' and ');
    case 'together':
      return 'all empty or all set';
  }
}

/** A rule in words, with the columns it is about. */
const wordsOf = (rule: Rule): string =>
  rule.check === undefined
    ? `no two rows may have the same ${quoteList(rule.columns)}`
    : `${quoteList(rule.columns)} must be ${inWords(rule.check)}`;

const names = (columns: readonly string[]): string => columns.map(escapeIdentifier).join(', ');

/**
 * The query that finds the rows, for the operator to run. The runner never
 * runs it. It is made as the migration is: every name through
 * `escapeIdentifier`, every value of a rule through `escapeLiteral`, and
 * all of them from the model. The rule is handed over as the database
 * names it now (`asItIsNow`).
 */
function queryFor(rule: Rule): string {
  const table = `${escapeIdentifier(rule.table.schema)}.${escapeIdentifier(rule.table.name)}`;
  if (rule.check !== undefined) {
    const row = isLocaleTable(rule.table) ? ['_document_id', '_locale'] : ['id'];
    // A CHECK lets a row pass when it cannot tell, and so does this.
    return `SELECT ${names(row)} FROM ${table} WHERE NOT (${checkExpressionSql(rule.check, rule.decimals)});`;
  }
  // A row with an empty value is outside a unique index.
  const set = rule.columns.map((column) => `${escapeIdentifier(column)} IS NOT NULL`);
  return `SELECT ${names(rule.columns)}, pg_catalog.count(*) FROM ${table} WHERE ${set.join(' AND ')} GROUP BY ${names(rule.columns)} HAVING pg_catalog.count(*) > 1;`;
}

/**
 * The error of a migration that rows of the database refuse, or nothing
 * when the failure was another one.
 *
 * The constraint, the table and the columns are those of the model of the
 * migration. What the driver names is only compared with them: when it
 * names a rule this migration does not bring, or none, the code is
 * answered bare, with no name, no query, and nothing guessed.
 *
 * @param migration the file and the number of the migration that failed
 * @param before the model before the migration: the snapshot of the one before it
 * @param after the snapshot of the migration
 * @param error what the driver threw
 */
export function rowsBreakRule(
  migration: { readonly file: string; readonly number: number },
  before: StorageModel,
  after: StorageModel,
  error: unknown,
): CmsError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const said = error as { code?: unknown; schema?: unknown; table?: unknown; constraint?: unknown };
  if (said.code !== CHECK_VIOLATION && said.code !== UNIQUE_VIOLATION) return undefined;

  const END = `The migration was rolled back and nothing was changed; the migrations before it stay applied.`;
  const matching = rulesOf(before, after, said.code).filter(
    (rule) =>
      rule.table.schema === said.schema &&
      rule.table.name === said.table &&
      rule.name === said.constraint,
  );
  const [brought] = matching;
  if (brought === undefined || matching.length !== 1) {
    return new CmsError(
      ERROR_CODES.DB_MIGRATION_ROWS_BREAK_RULE,
      `${migration.file} was not applied: rows of the database break a rule, and it is not one this migration adds or changes, so it is not named here. ${END} Look at the statements that were written into the file by hand.`,
      { details: { file: migration.file, number: migration.number } },
    );
  }

  // The driver named the rule as the migration had made things. From here
  // on everything is named as the database is after the rollback.
  const rule = asItIsNow(brought, before);
  if (rule === undefined) {
    return new CmsError(
      ERROR_CODES.DB_MIGRATION_ROWS_BREAK_RULE,
      `${migration.file} was not applied: rows break the rule "${brought.name}" that it adds: ${wordsOf(brought)}. The rule is on a table or a column that the same migration adds. ${END} No query can find those rows now: what the rule is on is not in the database. Look at the statements that were written into the file by hand.`,
      {
        details: {
          file: migration.file,
          number: migration.number,
          schema: brought.table.schema,
          constraint: brought.name,
          rule: brought.check?.rule ?? 'unique',
        },
      },
    );
  }

  const where = `"${rule.table.schema}"."${rule.table.name}"`;
  const isCheck = rule.check !== undefined;
  const what = wordsOf(rule);
  const gives = isCheck
    ? 'It returns ids and no values.'
    : 'It returns the values that occur more than once, which are data of the documents: mind where its output is kept.';
  return new CmsError(
    ERROR_CODES.DB_MIGRATION_ROWS_BREAK_RULE,
    `${migration.file} was not applied: rows of ${where} break the rule "${rule.name}" that it adds or changes: ${what}. ${END} To find the rows, run this query yourself. ${gives}\n\n  ${queryFor(rule)}\n\nRepair the rows or the definition, and run the command again.`,
    {
      details: {
        file: migration.file,
        number: migration.number,
        schema: rule.table.schema,
        table: rule.table.name,
        constraint: rule.name,
        columns: [...rule.columns],
        rule: rule.check?.rule ?? 'unique',
        query: queryFor(rule),
      },
    },
  );
}
