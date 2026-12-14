import { CmsError, ERROR_CODES } from '@skelacms/core';
import { describe, expect, test } from 'vitest';

import { isForTheOperator, outcomeOf, problemOf, refuse } from './problem.ts';

// What of an error a client of GraphQL sees (plan repository, ADR 0110,
// 0124): the decision of `problemOf`, which REST is answered by, without
// its status. One list for both APIs.

describe('the outcome of an error', () => {
  test('of an error that is none of ours is INTERNAL: no message, no details', () => {
    const error = Object.assign(new Error('SECRET in a message'), { details: { secret: 1 } });

    expect(outcomeOf(error)).toEqual({
      code: 'INTERNAL',
      message: 'Something failed on the server.',
    });
    expect(outcomeOf('a string')).toEqual(outcomeOf(error));
    expect(outcomeOf(undefined)).toEqual(outcomeOf(error));
    expect(isForTheOperator(error)).toBe(true);
  });

  test('of a CmsError whose code no client may see is INTERNAL too', () => {
    const error = new CmsError(ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED, 'SECRET', {
      details: { table: 'SECRET' },
    });

    expect(outcomeOf(error)).toEqual({
      code: 'INTERNAL',
      message: 'Something failed on the server.',
    });
    expect(JSON.stringify(outcomeOf(error))).not.toContain('SECRET');
  });

  test('of a refusal of the data layer keeps its code and its details, and is not for the operator', () => {
    const error = new CmsError(ERROR_CODES.VALIDATION_FAILED, 'A query was refused.', {
      details: { problems: [{ path: 'filter', rule: 'tooDeep', message: 'Too deep.' }] },
    });

    expect(outcomeOf(error)).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'The request was not accepted.',
      details: { problems: [{ path: 'filter', rule: 'tooDeep', message: 'Too deep.' }] },
    });
    expect(isForTheOperator(error)).toBe(false);
  });

  test.each([
    [ERROR_CODES.DB_QUERY_CANCELLED, 10],
    [ERROR_CODES.DB_TRANSACTION_ABORTED, 1],
    [ERROR_CODES.DB_POOL_TIMEOUT, 1],
  ])('of %s says after how many seconds to send it again, as REST does', (code, seconds) => {
    const error = new CmsError(code, 'It did not work.');

    expect(outcomeOf(error).retryAfter).toBe(seconds);
    expect(outcomeOf(error).retryAfter).toBe(problemOf(error).retryAfter);
    expect(isForTheOperator(error)).toBe(true);
  });

  test('is the code and the details of the problem, for every code a client may see', () => {
    for (const code of [
      ERROR_CODES.VALIDATION_FAILED,
      ERROR_CODES.NOT_FOUND,
      ERROR_CODES.VERSION_CONFLICT,
      ERROR_CODES.UNIQUE_VIOLATION,
    ]) {
      const error = new CmsError(code, 'x', { details: { currentVersion: 3 } });
      const { code: problemCode, details } = problemOf(error);

      expect(outcomeOf(error)).toMatchObject({ code: problemCode, details });
      expect(outcomeOf(error).message).not.toBe('x');
    }
  });

  test('RATE_LIMITED from anywhere but the rate limit is INTERNAL, as for REST', () => {
    expect(outcomeOf(new CmsError(ERROR_CODES.RATE_LIMITED, 'x')).code).toBe('INTERNAL');
  });

  test('the server refuses a request with 406 as a problem of its own', () => {
    expect(problemOf(refuse(406, 'headers.accept', 'accept', 'No.'))).toEqual({
      status: 406,
      code: 'VALIDATION_FAILED',
      details: { problems: [{ path: 'headers.accept', rule: 'accept', message: 'No.' }] },
    });
  });
});
