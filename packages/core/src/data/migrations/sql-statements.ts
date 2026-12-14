import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { MigrationProblem } from './diff-storage.ts';

// What a migration file may not contain (plan repository, ADR 0050).
//
// A migration runs inside one transaction that the runner opened, as the
// owner role, under a lock, with an empty search_path. A file that ends the
// transaction, changes the role or changes a setting of the session would
// carry on without one of those. Such statements are refused before
// anything runs.
//
// THIS GUARDS REVIEWED CODE AGAINST AN ACCIDENT. IT DOES NOT STOP INTENT.
// A DO block that EXECUTEs 'reset role' does the same and passes: the first
// words of each statement are looked at, and two things anywhere in it
// (set_config, a Unicode escape), but never the inside of a string. Whoever writes a migration is the owner already.
//
// The file is split by a small lexer, not by regular expressions over the
// text: a keyword in a comment or a string is not a statement, and a
// statement is not hidden behind a comment.

/** One statement of a file: where it starts, and the words it starts with. */
export interface SqlStatement {
  /** The line of its first word, from 1. */
  readonly line: number;
  /**
   * Its first words, in upper case, up to the first thing that is not a
   * word. A quoted identifier counts as a word: SET "role" is SET ROLE.
   */
  readonly words: readonly string[];
  /**
   * What it contains, anywhere outside a comment or a string, that a
   * migration may not: a Unicode-escaped identifier or string (U&"..."),
   * or the name of the function set_config.
   */
  readonly contains: readonly ('unicodeEscape' | 'setConfig')[];
}

const MAX_WORDS = 5;

interface OpenStatement {
  line: number;
  words: string[];
  isCollecting: boolean;
  contains: Set<'unicodeEscape' | 'setConfig'>;
}

const closed = (statement: OpenStatement): SqlStatement => ({
  line: statement.line,
  words: statement.words,
  contains: [...statement.contains].sort(),
});

/**
 * The opening of a dollar-quoted string at an index, or undefined when the
 * dollar sign there opens none: $$ or $tag$, where a tag is like an
 * identifier without a dollar sign. $1 is a parameter, not a quote.
 */
function dollarTag(sql: string, index: number): string | undefined {
  const DOLLAR = '$';
  let end = index + 1;
  const first = sql[end] ?? '';
  if (first !== DOLLAR) {
    if (!(/[A-Za-z_]/.test(first) || first > '\x7f')) return undefined;
    while (end < sql.length && (/[A-Za-z0-9_]/.test(sql[end] ?? '') || (sql[end] ?? '') > '\x7f')) {
      end += 1;
    }
    if (sql[end] !== DOLLAR) return undefined;
  }
  return sql.slice(index, end + 1);
}

const isWordStart = (character: string): boolean =>
  /[A-Za-z_]/.test(character) || character > '\x7f';
const isWordPart = (character: string): boolean =>
  /[A-Za-z0-9_$]/.test(character) || character > '\x7f';

/**
 * Splits SQL into statements at the semicolons that are not inside a
 * comment, a string, a quoted identifier or a dollar-quoted string.
 *
 * It knows: line comments, block comments (which nest in PostgreSQL),
 * strings with a doubled quote, E'' strings with backslash escapes, quoted
 * identifiers and dollar quoting with and without a tag.
 *
 * It does not know the bodies of SQL-standard functions (BEGIN ATOMIC ...
 * END), which contain bare semicolons. Such a body is cut into pieces, one
 * of which starts with END and is refused. Write the body in dollar quotes.
 */
export function splitStatements(sql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let line = 1;
  let index = 0;
  let current: OpenStatement | undefined;

  const advance = (to: number): void => {
    for (let position = index; position < to && position < sql.length; position += 1) {
      if (sql[position] === '\n') line += 1;
    }
    index = Math.min(to, sql.length);
  };
  const start = (): OpenStatement => {
    current ??= { line, words: [], isCollecting: true, contains: new Set() };
    return current;
  };
  const addWord = (word: string): void => {
    const statement = start();
    if (statement.isCollecting && statement.words.length < MAX_WORDS) {
      statement.words.push(word.toUpperCase());
    }
  };
  const stopCollecting = (): void => {
    start().isCollecting = false;
  };
  /** The index after a quoted run that starts at "from" and doubles its quote to escape it. */
  const endOfQuoted = (from: number, quote: string, hasBackslashEscapes: boolean): number => {
    let position = from + 1;
    while (position < sql.length) {
      const character = sql[position];
      if (hasBackslashEscapes && character === '\\') {
        position += 2;
      } else if (character === quote) {
        if (sql[position + 1] !== quote) return position + 1;
        position += 2;
      } else {
        position += 1;
      }
    }
    return sql.length;
  };

  while (index < sql.length) {
    const character = sql[index] ?? '';

    if (/\s/.test(character)) {
      advance(index + 1);
    } else if (sql.startsWith('--', index)) {
      const end = sql.indexOf('\n', index);
      advance(end === -1 ? sql.length : end);
    } else if (sql.startsWith('/*', index)) {
      let depth = 1;
      let position = index + 2;
      while (position < sql.length && depth > 0) {
        if (sql.startsWith('/*', position)) {
          depth += 1;
          position += 2;
        } else if (sql.startsWith('*/', position)) {
          depth -= 1;
          position += 2;
        } else {
          position += 1;
        }
      }
      advance(position);
    } else if (character === ';') {
      if (current !== undefined) statements.push(closed(current));
      current = undefined;
      advance(index + 1);
    } else if (character === "'") {
      stopCollecting();
      advance(endOfQuoted(index, "'", false));
    } else if (character === '"') {
      const end = endOfQuoted(index, '"', false);
      const identifier = sql.slice(index + 1, end - 1).replaceAll('""', '"');
      if (identifier === 'set_config') start().contains.add('setConfig');
      addWord(identifier);
      advance(end);
    } else if (character === '$') {
      const tag = dollarTag(sql, index);
      stopCollecting();
      if (tag === undefined) {
        advance(index + 1);
      } else {
        const end = sql.indexOf(tag, index + tag.length);
        advance(end === -1 ? sql.length : end + tag.length);
      }
    } else if (isWordStart(character)) {
      let end = index + 1;
      while (end < sql.length && isWordPart(sql[end] ?? '')) end += 1;
      const word = sql.slice(index, end);
      if (sql[end] === "'" && /^[eEbBxXnN]$/.test(word)) {
        // A prefix of a string, not a word: E'...', B'...', X'...', N'...'.
        stopCollecting();
        advance(endOfQuoted(end, "'", /^[eE]$/.test(word)));
      } else {
        if (word.toLowerCase() === 'set_config') start().contains.add('setConfig');
        // U&"..." and U&'...': an identifier or a string with Unicode escapes.
        const opensEscape = sql[end] === '&' && (sql[end + 1] === '"' || sql[end + 1] === "'");
        if (/^[uU]$/.test(word) && opensEscape) start().contains.add('unicodeEscape');
        addWord(word);
        advance(end);
      }
    } else {
      stopCollecting();
      advance(index + 1);
    }
  }
  if (current !== undefined) statements.push(closed(current));
  return statements;
}

const TRANSACTION_CONTROL = new Set([
  'BEGIN',
  'START',
  'COMMIT',
  'END',
  'ROLLBACK',
  'ABORT',
  'SAVEPOINT',
  'RELEASE',
]);

const ENDS_THE_TRANSACTION =
  'it controls the transaction. The runner opens and commits one transaction for each migration, and with it hold the lock and the owner role';
const CHANGES_THE_ROLE =
  'it changes the role. A migration runs as the owner role; RESET ROLE would give back the user that deploys, who may create roles';
const CHANGES_THE_SEARCH_PATH =
  'it changes search_path. A migration runs with an empty one and writes its schemas out';
const CHANGES_THE_LOCK_TIMEOUT =
  'it changes lock_timeout. The runner sets it for the whole migration, so that a migration that cannot get a lock gives up instead of holding up every query behind it. Use "skelacms db migrate --lock-timeout"';
const OUTLIVES_THE_TRANSACTION =
  'it changes a setting beyond this transaction, and with it the migrations that follow. Use SET LOCAL';

const USES_A_UNICODE_ESCAPE =
  'it has an identifier or a string with Unicode escapes (U&"..." or U&\'...\'), which this check cannot read. Write it without the escapes';
const CALLS_SET_CONFIG =
  'it names set_config, which changes a setting, the role and search_path among them, as SET does. Use SET LOCAL';

/** Why a statement that starts with these words is refused, or undefined when it is not. */
function reasonToRefuse(words: readonly string[]): string | undefined {
  const [first, second] = words;
  if (first === undefined) return undefined;

  if (TRANSACTION_CONTROL.has(first)) return ENDS_THE_TRANSACTION;
  if (first === 'PREPARE' && second === 'TRANSACTION') return ENDS_THE_TRANSACTION;
  if (first === 'RESET') {
    return second === 'ROLE' || second === 'SESSION' ? CHANGES_THE_ROLE : OUTLIVES_THE_TRANSACTION;
  }
  if (first === 'DISCARD') return OUTLIVES_THE_TRANSACTION;
  if (first !== 'SET') return undefined;

  const rest = words.slice(1);
  const scope =
    rest[0] === 'LOCAL' || (rest[0] === 'SESSION' && rest[1] !== undefined) ? rest[0] : undefined;
  const [parameter, next] = scope === undefined ? rest : rest.slice(1);

  if (parameter === 'CONSTRAINTS') return undefined;
  if (parameter === 'TRANSACTION' || parameter === 'CHARACTERISTICS') return ENDS_THE_TRANSACTION;
  if (
    parameter === 'ROLE' ||
    parameter === 'AUTHORIZATION' ||
    parameter === 'SESSION_AUTHORIZATION' ||
    (parameter === 'SESSION' && next === 'AUTHORIZATION')
  ) {
    return CHANGES_THE_ROLE;
  }
  // SET SCHEMA 'x' is another way to write SET search_path TO x.
  if (parameter === 'SEARCH_PATH' || parameter === 'SCHEMA') return CHANGES_THE_SEARCH_PATH;
  if (parameter === 'LOCK_TIMEOUT') return CHANGES_THE_LOCK_TIMEOUT;
  if (scope !== 'LOCAL') return OUTLIVES_THE_TRANSACTION;
  return undefined;
}

/**
 * The statements of a migration file that are refused, each as a problem
 * that names the file, the line and the reason.
 */
export function findRefusedStatements(fileName: string, sql: string): MigrationProblem[] {
  const problems: MigrationProblem[] = [];
  for (const statement of splitStatements(sql)) {
    const reason =
      reasonToRefuse(statement.words) ??
      (statement.contains.includes('unicodeEscape')
        ? USES_A_UNICODE_ESCAPE
        : statement.contains.includes('setConfig')
          ? CALLS_SET_CONFIG
          : undefined);
    if (reason === undefined) continue;
    const shown = statement.words.slice(0, 3).join(' ');
    problems.push({
      code: ERROR_CODES.DB_MIGRATION_REFUSED_STATEMENT,
      subject: fileName + ':' + String(statement.line),
      message:
        'A migration may not contain the statement "' +
        shown +
        '" (' +
        fileName +
        ', line ' +
        String(statement.line) +
        '): ' +
        reason +
        '.',
    });
  }
  return problems;
}

/**
 * The session a migration runs in, as SQL for the runner (ADR 0026, 0050).
 * Here, and not in the runner, because this is the one file that may name
 * the setting: it holds both halves of one rule, "a migration runs with an
 * empty search path" and "a migration may not change it".
 */
export const MIGRATION_SESSION = {
  /** Empties the search path until the end of the transaction. */
  emptySearchPath: "select pg_catalog.set_config('search_path', '', true)",
  /** Sets the lock timeout until the end of the transaction. One parameter: milliseconds, as text. */
  setLockTimeout: "select pg_catalog.set_config('lock_timeout', $1, true)",
  /** Reads what a migration may not change: the columns `path` and `lockTimeout`. */
  read: `select pg_catalog.current_setting('search_path') as path,
                pg_catalog.current_setting('lock_timeout') as "lockTimeout"`,
} as const;
