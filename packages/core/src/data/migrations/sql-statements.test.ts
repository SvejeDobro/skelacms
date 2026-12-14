import { describe, expect, test } from 'vitest';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import { findRefusedStatements, splitStatements } from './sql-statements.ts';

const wordsOf = (sql: string): string[] =>
  splitStatements(sql).map((statement) => statement.words.join(' '));
const refused = (sql: string): string[] =>
  findRefusedStatements('0002_x.sql', sql).map((problem) => problem.subject);

describe('splitting a file into statements', () => {
  test('one statement per semicolon, with the line it starts on', () => {
    expect(splitStatements('CREATE TABLE a (x int);\n\n  ALTER TABLE a ADD y int;\n')).toEqual([
      { line: 1, words: ['CREATE', 'TABLE', 'A'], contains: [] },
      { line: 3, words: ['ALTER', 'TABLE', 'A', 'ADD', 'Y'], contains: [] },
    ]);
  });

  test('a last statement needs no semicolon, and empty statements are none', () => {
    expect(wordsOf(';;\n  ;\nSELECT 1')).toEqual(['SELECT']);
    expect(wordsOf('')).toEqual([]);
    expect(wordsOf('  \n -- nothing\n /* at all */ ')).toEqual([]);
  });

  test('words are collected up to the first thing that is not a word', () => {
    expect(wordsOf('SET LOCAL lock_timeout = 5')).toEqual(['SET LOCAL LOCK_TIMEOUT']);
    expect(wordsOf("SELECT 'a', b")).toEqual(['SELECT']);
    expect(wordsOf('GRANT SELECT ON TABLE "content"."articles" TO x')).toEqual([
      'GRANT SELECT ON TABLE CONTENT',
    ]);
  });

  test('a semicolon in a line comment ends nothing', () => {
    expect(wordsOf('SELECT 1 -- ; COMMIT;\n, 2;')).toEqual(['SELECT']);
  });

  test('a semicolon in a block comment ends nothing, also when comments nest', () => {
    expect(wordsOf('SELECT /* ; COMMIT; */ 1;')).toEqual(['SELECT']);
    expect(wordsOf('SELECT /* a /* b; */ COMMIT; */ 1; RESET ROLE')).toEqual([
      'SELECT',
      'RESET ROLE',
    ]);
  });

  test('a semicolon in a string ends nothing, with a doubled quote inside', () => {
    expect(wordsOf("SELECT 'a; COMMIT; ''b''; ROLLBACK'; SELECT 2")).toEqual(['SELECT', 'SELECT']);
  });

  test('a backslash is an escape in an E string, and only there', () => {
    // In E'...' the quote after a backslash does not end the string.
    expect(wordsOf("SELECT E'a\\'; COMMIT; --'; SELECT 2")).toEqual(['SELECT', 'SELECT']);
    // In a plain string it does: the backslash is a character like any other.
    expect(wordsOf("SELECT 'a\\'; COMMIT; --'; SELECT 2")).toEqual(['SELECT', 'COMMIT']);
  });

  test('a semicolon in a quoted identifier ends nothing', () => {
    expect(wordsOf('SELECT 1 AS "a; COMMIT; ""b"""; SELECT 2')).toEqual(['SELECT', 'SELECT']);
  });

  test('a semicolon in a dollar-quoted string ends nothing, with and without a tag', () => {
    expect(wordsOf('DO $$ BEGIN PERFORM 1; COMMIT; END $$; SELECT 2')).toEqual(['DO', 'SELECT']);
    expect(wordsOf('DO $body$ BEGIN x := $$a;b$$; END $body$; SELECT 2')).toEqual(['DO', 'SELECT']);
  });

  test('a parameter is not a dollar quote', () => {
    expect(wordsOf('SELECT $1; COMMIT; SELECT $2')).toEqual(['SELECT', 'COMMIT', 'SELECT']);
  });

  test('a dollar sign inside an identifier opens nothing', () => {
    expect(wordsOf('SELECT a$b$ FROM t; COMMIT; SELECT 1 AS c$b$')).toEqual([
      'SELECT A$B$ FROM T',
      'COMMIT',
      'SELECT',
    ]);
  });

  test('what is never closed runs to the end of the file, and hides no later statement as allowed', () => {
    expect(wordsOf("SELECT 'never closed; COMMIT;")).toEqual(['SELECT']);
    expect(wordsOf('SELECT /* never closed; COMMIT;')).toEqual(['SELECT']);
    expect(wordsOf('SELECT $$ never closed; COMMIT;')).toEqual(['SELECT']);
  });

  test('a comment before a statement does not hide it', () => {
    expect(wordsOf('/* harmless */ COMMIT;\n-- harmless\nRESET ROLE;')).toEqual([
      'COMMIT',
      'RESET ROLE',
    ]);
    expect(splitStatements('-- a\n-- b\n\nCOMMIT;')[0]?.line).toBe(4);
  });

  test('a quoted identifier counts as a word, in upper case', () => {
    expect(wordsOf('SET "role" = \'x\'')).toEqual(['SET ROLE']);
    expect(wordsOf('set local "search_path" to public')).toEqual([
      'SET LOCAL SEARCH_PATH TO PUBLIC',
    ]);
  });
});

describe('statements a migration may not contain', () => {
  test.each([
    'BEGIN',
    'begin transaction isolation level serializable',
    'START TRANSACTION',
    'COMMIT',
    'commit and chain',
    'END',
    'ROLLBACK',
    'ROLLBACK TO SAVEPOINT a',
    'ABORT',
    'SAVEPOINT a',
    'RELEASE SAVEPOINT a',
    "PREPARE TRANSACTION 'x'",
    'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE',
    'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
  ])('transaction control: %s', (statement) => {
    const problems = findRefusedStatements('0002_x.sql', 'SELECT 1;\n' + statement + ';');
    expect(problems.map((problem) => [problem.code, problem.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_REFUSED_STATEMENT, '0002_x.sql:2'],
    ]);
    expect(problems[0]?.message).toContain('controls the transaction');
  });

  test.each([
    'SET ROLE other',
    'set role none',
    'SET LOCAL ROLE other',
    'SET SESSION ROLE other',
    "SET role = 'other'",
    'SET "role" TO other',
    'RESET ROLE',
    'reset role',
    'SET SESSION AUTHORIZATION other',
    'SET LOCAL SESSION AUTHORIZATION other',
    'SET SESSION SESSION AUTHORIZATION DEFAULT',
    "SET session_authorization = 'other'",
    'RESET SESSION AUTHORIZATION',
  ])('the role: %s', (statement) => {
    const problems = findRefusedStatements('0002_x.sql', statement);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('changes the role');
  });

  test.each([
    'SET search_path = content',
    'SET LOCAL search_path TO content, public',
    "SET SESSION search_path = ''",
    'SET "search_path" = content',
    "SET SCHEMA 'content'",
    "SET LOCAL SCHEMA 'content'",
  ])('the search path: %s', (statement) => {
    const problems = findRefusedStatements('0002_x.sql', statement);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('search_path');
  });

  test.each([
    "SET statement_timeout = '5s'",
    'SET SESSION statement_timeout = 0',
    "SET TIME ZONE 'UTC'",
    'SET myextension.setting = 1',
    'RESET lock_timeout',
    'RESET ALL',
    'DISCARD ALL',
    'DISCARD PLANS',
  ])('a setting that outlives the transaction: %s', (statement) => {
    const problems = findRefusedStatements('0002_x.sql', statement);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('beyond this transaction');
  });

  test.each([
    "SET LOCAL lock_timeout = '5s'",
    'SET LOCAL lock_timeout TO 0',
    'set local "lock_timeout" = 0',
    'SET lock_timeout = 0',
  ])('refused, because the runner sets the lock timeout: %s', (statement) => {
    const problems = findRefusedStatements('0002_x.sql', statement);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('lock_timeout');
    expect(problems[0]?.message).toContain('--lock-timeout');
  });

  test.each([
    'SET LOCAL statement_timeout = 0',
    "SET LOCAL TIME ZONE 'UTC'",
    'SET CONSTRAINTS ALL DEFERRED',
    "UPDATE content.articles SET status = 'idea'",
    'ALTER TABLE content.articles ALTER COLUMN status SET NOT NULL',
    'ALTER TABLE content.articles SET (fillfactor = 90)',
    'PREPARE plan AS SELECT 1',
    'CREATE FUNCTION content.f() RETURNS int LANGUAGE sql SET search_path = pg_catalog AS $$ SELECT 1 $$',
    "INSERT INTO content.articles (status) VALUES ('COMMIT; RESET ROLE')",
    "COMMENT ON TABLE content.articles IS 'BEGIN; COMMIT'",
    'SELECT 1 -- COMMIT',
    'SELECT 1 /* RESET ROLE; */',
    'CREATE TABLE content.commit (begin_at date, "END" text)',
  ])('allowed: %s', (statement) => {
    expect(refused(statement + ';')).toEqual([]);
  });

  test('every refused statement of a file is reported, each with its line', () => {
    const sql =
      'CREATE TABLE content.a (x int);\nCOMMIT;\n\n/* c */ RESET ROLE;\nSET LOCAL statement_timeout = 1;\nset search_path = x;';
    expect(refused(sql)).toEqual(['0002_x.sql:2', '0002_x.sql:4', '0002_x.sql:6']);
  });

  test('the body of an SQL-standard function is cut at its semicolons, and its END is refused', () => {
    const sql = 'CREATE FUNCTION content.f() RETURNS int BEGIN ATOMIC SELECT 1; SELECT 2; END;';
    expect(refused(sql)).toEqual(['0002_x.sql:1']);
  });

  test.each([
    "SELECT pg_catalog.set_config('role', 'other', false)",
    "SELECT set_config('search_path', 'content', true)",
    "SELECT SET_CONFIG('role', 'other', false)",
    "SELECT \"set_config\"('role', 'other', false)",
    "SELECT pg_catalog . \"set_config\" ('role', 'other', false)",
    "SELECT 1 WHERE 'x' = /* c */ set_config('role', 'other', false)",
    "CREATE VIEW published.v AS SELECT set_config('role', 'other', false)",
  ])('set_config, wherever it stands in a statement: %s', (statement) => {
    const problems = findRefusedStatements('0002_x.sql', 'SELECT 1;\n' + statement + ';');
    expect(problems.map((problem) => problem.subject)).toEqual(['0002_x.sql:2']);
    expect(problems[0]?.message).toContain('set_config');
  });

  test.each([
    'SET LOCAL U&"\\0072ole" = \'other\'',
    'SET LOCAL u&"\\0072ole" = \'other\'',
    "SELECT U&\"\\0073et_config\"('role', 'other', false)",
    "SELECT U&'\\0061'",
    'CREATE TABLE content.x (U&"d\\0061ta" text)',
    'SELECT U&"a" UESCAPE \'!\'',
  ])('a Unicode escape, which is never decoded and so never allowed: %s', (statement) => {
    const problems = findRefusedStatements('0002_x.sql', statement + ';');
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('Unicode escapes');
  });

  test.each([
    "SELECT 'set_config(1)', 'U&\"x\"'",
    'SELECT 1 -- set_config U&"x"',
    "SELECT 1 /* set_config( U&'x' */",
    'SELECT u & 1 FROM content.t',
    'SELECT "U" FROM content.t',
    'SELECT "SET_CONFIG"()',
    'SELECT my_set_config(), set_configuration FROM content.t',
    "COMMENT ON TABLE content.t IS 'see set_config'",
  ])('neither, where it only looks like one: %s', (statement) => {
    expect(refused(statement + ';')).toEqual([]);
  });

  test('a statement refused for its first words is reported once', () => {
    expect(
      refused("RESET ROLE; SET ROLE U&\"x\"; SELECT set_config('a', 'b', true), U&'c';"),
    ).toHaveLength(3);
  });

  // The limit of this check, written down as tests: it reads the first
  // words of statements and nothing inside them (ADR 0050).
  test.each([
    "DO $$ BEGIN EXECUTE 'reset role'; END $$",
    "DO $$ BEGIN PERFORM set_config('role', 'other', false); END $$",
    "DO $$ BEGIN EXECUTE 'select set_config(''role'', ''other'', false)'; END $$",
  ])('not caught, and known: %s', (statement) => {
    expect(refused(statement + ';')).toEqual([]);
  });
});
