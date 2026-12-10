import { describe, expect, test } from 'vitest';

import { CmsError } from './cms-error.ts';
import { ERROR_CODES } from './error-codes.ts';
import { withoutSecrets } from './without-secrets.ts';

describe('CmsError', () => {
  test('carries a code, a message and details', () => {
    const error = new CmsError(ERROR_CODES.DB_CONNECTION_FAILED, 'No answer.', {
      details: { target: 'postgres://app@db/acme' },
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('CmsError');
    expect(error.code).toBe('DB_CONNECTION_FAILED');
    expect(error.message).toBe('No answer.');
    expect(error.details).toEqual({ target: 'postgres://app@db/acme' });
    expect(error.cause).toBeUndefined();
  });

  test('keeps the error it came from as the standard cause', () => {
    const original = new Error('connection refused');
    const error = new CmsError(ERROR_CODES.DB_CONNECTION_FAILED, 'No answer.', { cause: original });

    expect(error.cause).toBe(original);
  });

  test('has no cause property at all when none was given', () => {
    const error = new CmsError(ERROR_CODES.DB_CONNECTION_FAILED, 'No answer.');

    expect(Object.hasOwn(error, 'cause')).toBe(false);
  });
});

describe('a cause without secrets', () => {
  test('keeps the name, the message, the code and the stack, with the secret removed from each', () => {
    const original = Object.assign(new TypeError('bad password hunter2 given'), {
      code: 'E_hunter2',
      input: 'postgres://app:hunter2@db/acme',
    });
    original.stack = 'TypeError: bad password hunter2 given\n    at connect (hunter2.js:1:1)';

    const copy = withoutSecrets(original, ['hunter2']);

    expect(copy.name).toBe('TypeError');
    expect(copy.message).toBe('bad password *** given');
    expect((copy as { code?: unknown }).code).toBe('E_***');
    expect(copy.stack).toBe('TypeError: bad password *** given\n    at connect (***.js:1:1)');
  });

  test('drops every other property, which is where a parser keeps what it was given', () => {
    const original = Object.assign(new Error('Invalid URL'), {
      input: 'postgres://app:hunter2@db/acme',
    });

    const copy = withoutSecrets(original, []);

    expect(Object.keys(copy)).toEqual([]);
    expect(Object.hasOwn(copy, 'input')).toBe(false);
  });

  test('gives an error with an empty message one from its code and the errors it holds', () => {
    // What Node throws when localhost resolves to ::1 and 127.0.0.1 and both refuse.
    const original = Object.assign(
      new AggregateError(
        [new Error('connect ECONNREFUSED ::1:5432'), new Error('refused hunter2 at 127.0.0.1')],
        '',
      ),
      { code: 'ECONNREFUSED' },
    );

    const copy = withoutSecrets(original, ['hunter2']);

    expect(copy.message).toBe(
      'ECONNREFUSED: connect ECONNREFUSED ::1:5432: refused *** at 127.0.0.1',
    );
    expect(Object.hasOwn(copy, 'errors')).toBe(false);
  });

  test('and its name when it has nothing else', () => {
    expect(withoutSecrets(new RangeError(''), []).message).toBe('RangeError');
  });

  test('makes an error of something that is not one', () => {
    expect(withoutSecrets('failed with hunter2', ['hunter2']).message).toBe('failed with ***');
  });
});
