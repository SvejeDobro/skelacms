import { inspect } from 'node:util';

import { describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import { queryFailed } from './query-failed.ts';

// What the driver throws for a broken CHECK, with the row in its detail.
function driverError(): Error {
  return Object.assign(new Error('new row for relation "orders" violates check constraint "c"'), {
    code: '23514',
    detail: 'Failing row contains (1, ana@example.test, Tajna 4711).',
    where: 'SQL statement with Tajna 4711',
    hint: 'A hint with Tajna 4711',
    schema: 'content',
    table: 'orders',
    column: 'email',
    constraint: 'col_x_fld_y_max_length_check',
    internalQuery: "select 'Tajna 4711'",
  });
}

const everything = (error: unknown): string =>
  inspect(error, { depth: 20, showHidden: true, getters: true }) + JSON.stringify(error);

describe('queryFailed', () => {
  test('keeps the SQLSTATE, the constraint, the table and the column', () => {
    const error = queryFailed(driverError());
    expect(error).toBeInstanceOf(CmsError);
    expect(error.code).toBe(ERROR_CODES.DB_QUERY_FAILED);
    expect(error.details).toEqual({
      sqlState: '23514',
      constraint: 'col_x_fld_y_max_length_check',
      table: 'orders',
      column: 'email',
    });
    expect(error.message).toBe('The database refused a query (SQLSTATE 23514).');
  });

  test('keeps nothing else: no message, detail, where or hint of the driver, and no cause', () => {
    const error = queryFailed(driverError());
    expect(error.cause).toBeUndefined();
    const text = everything(error);
    expect(text).not.toContain('4711');
    expect(text).not.toContain('example.test');
    expect(text).not.toContain('new row for relation');
  });

  test('a message that quotes a value is not passed on', () => {
    const error = queryFailed(
      Object.assign(new Error('invalid input syntax for type date: "Tajna 4711"'), {
        code: '22007',
      }),
    );
    expect(error.details).toEqual({ sqlState: '22007' });
    expect(everything(error)).not.toContain('4711');
  });

  test('a failed connection keeps the code of the system error and no address', () => {
    const error = queryFailed(
      Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:5432'), {
        code: 'ECONNREFUSED',
        address: '10.1.2.3',
      }),
    );
    expect(error.details).toEqual({ systemCode: 'ECONNREFUSED' });
    expect(error.message).toBe('A query could not be run on the database.');
    expect(everything(error)).not.toContain('10.1.2.3');
  });

  test.each([
    ['a code that is neither', { code: 'Tajna 4711' }],
    ['a code that is not text', { code: 23514 }],
    ['a name longer than a name can be', { constraint: 'x'.repeat(64), table: 'č'.repeat(32) }],
    ['a name that is not text', { constraint: { a: 1 }, table: 7, column: '' }],
  ])('%s is dropped', (_name, properties) => {
    expect(queryFailed(Object.assign(new Error('x'), properties)).details).toEqual({});
  });

  test.each([['text'], [null], [undefined], [42]])(
    'something thrown that is no error (%s) still gives the error',
    (thrown) => {
      const error = queryFailed(thrown);
      expect(error.code).toBe(ERROR_CODES.DB_QUERY_FAILED);
      expect(error.details).toEqual({});
    },
  );

  test('an error of ours is returned as it is', () => {
    const ours = new CmsError(ERROR_CODES.VALIDATION_FAILED, 'Refused.');
    expect(queryFailed(ours)).toBe(ours);
  });
});

describe('a transaction the database ended for a reason of its own (ADR 0096)', () => {
  test.each([
    ['40P01', 'a conflict with another one'],
    ['40001', 'a conflict with another one'],
    ['55P03', 'A lock was not granted in time'],
    ['25P03', 'stood idle too long'],
  ])('SQLSTATE %s says that the operation may be sent again', (code, reason) => {
    const error = queryFailed(
      Object.assign(new Error('deadlock detected'), {
        code,
        detail: 'Process 1 waits for ShareLock on transaction 2; Tajna 4711',
        where: 'while inserting index tuple (0,1) in relation "x"; Tajna 4711',
        table: 'orders',
      }),
    );
    expect(error.code).toBe(ERROR_CODES.DB_TRANSACTION_ABORTED);
    expect(error.details).toEqual({ sqlState: code });
    expect(error.message).toContain('may be sent again');
    expect(error.message).toContain(reason);
    expect(error.cause).toBeUndefined();
    expect(everything(error)).not.toContain('Tajna');
  });

  test('a statement that was cancelled has a code of its own, and is not told to send it again', () => {
    const error = queryFailed(
      Object.assign(new Error('canceling statement due to statement timeout'), {
        code: '57014',
        where: 'while reading Tajna 4711',
        table: 'orders',
      }),
    );
    expect(error.code).toBe(ERROR_CODES.DB_QUERY_CANCELLED);
    expect(error.details).toEqual({ sqlState: '57014' });
    expect(error.message).not.toContain('may be sent again');
    expect(error.cause).toBeUndefined();
    expect(everything(error)).not.toContain('Tajna');
  });

  test.each(['40002', '40003', '55006', '25P02', '57P01', '23505'])(
    'SQLSTATE %s does not',
    (code) => {
      expect(queryFailed(Object.assign(new Error('x'), { code })).code).toBe(
        ERROR_CODES.DB_QUERY_FAILED,
      );
    },
  );
});
