import { inspect } from 'node:util';

import { describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { parseConnectionString } from './parse-connection-string.ts';

const PASSWORD = 'hunter2-s3cret';

/** Everything a log or a terminal could show of a value. */
function everythingShownOf(value: unknown): string {
  const seen: unknown[] = [];
  for (let current = value; current instanceof Error; current = current.cause) {
    seen.push(
      current.message,
      current.stack,
      JSON.stringify(current),
      JSON.stringify(current, Object.getOwnPropertyNames(current)),
    );
  }
  return [inspect(value, { depth: 10, showHidden: true, getters: true }), ...seen].join('\n');
}

function failureOf(action: () => unknown): CmsError {
  try {
    action();
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a CmsError.');
}

describe('a connection string that can be used', () => {
  const address = parseConnectionString(
    `postgres://acme_deploy:${PASSWORD}@db.example.com:5433/acme?sslmode=require`,
    'DATABASE_OWNER_URL',
  );

  test('gives the user, the database and a form that is safe to print', () => {
    expect(address.user).toBe('acme_deploy');
    expect(address.database).toBe('acme');
    expect(address.redacted).toBe('postgres://acme_deploy:***@db.example.com:5433/acme');
  });

  test('does not show the password when it is printed or serialized', () => {
    expect(everythingShownOf(address)).not.toContain(PASSWORD);
    expect(JSON.stringify(address)).not.toContain(PASSWORD);
  });

  test('decodes the user and the database', () => {
    const encoded = parseConnectionString('postgresql://a%40b@localhost/my%2Ddb', 'X');

    expect(encoded.user).toBe('a@b');
    expect(encoded.database).toBe('my-db');
    expect(encoded.redacted).toBe('postgres://a%40b@localhost/my%2Ddb');
  });

  test('removes the password from an error of the connection, also in its encoded form', () => {
    const withEncoded = parseConnectionString('postgres://app:p%40ss%2Fword@localhost/acme', 'X');
    const original = Object.assign(
      new Error('auth failed for postgres://app:p%40ss%2Fword@localhost/acme with p@ss/word'),
      { input: 'postgres://app:p%40ss%2Fword@localhost/acme' },
    );

    const shown = everythingShownOf(withEncoded.withoutSecrets(original));

    expect(shown).not.toContain('p@ss/word');
    expect(shown).not.toContain('p%40ss%2Fword');
  });

  test('removes a password given as a parameter', () => {
    const address2 = parseConnectionString(
      `postgres://app@localhost/acme?password=${PASSWORD}`,
      'X',
    );

    expect(address2.redacted).toBe('postgres://app@localhost/acme');
    expect(everythingShownOf(address2.withoutSecrets(new Error(`no: ${PASSWORD}`)))).not.toContain(
      PASSWORD,
    );
  });
});

describe('a connection string that cannot be used', () => {
  test.each([
    ['not a URL at all', `acme_deploy:${PASSWORD}`],
    ['a port that is not a number', `postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme`],
    ['a broken escape', `postgres://acme_deploy:${PASSWORD}%E0%A4%A@localhost/acme`],
    ['another protocol', `mysql://acme_deploy:${PASSWORD}@localhost/acme`],
    ['no user', `postgres://:${PASSWORD}@localhost/acme`],
    ['no database', `postgres://acme_deploy:${PASSWORD}@localhost`],
  ])('is refused with a code: %s', (_name, text) => {
    const error = failureOf(() => parseConnectionString(text, 'DATABASE_OWNER_URL'));

    expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
    expect(error.message).toContain('DATABASE_OWNER_URL');
    expect(error.details).toEqual({ from: 'DATABASE_OWNER_URL' });
  });

  test.each([
    ['not a URL at all', `acme_deploy:${PASSWORD}`],
    ['a port that is not a number', `postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme`],
    ['a broken escape', `postgres://acme_deploy:${PASSWORD}%E0%A4%A@localhost/acme`],
    ['another protocol', `mysql://acme_deploy:${PASSWORD}@localhost/acme`],
    ['no database', `postgres://acme_deploy:${PASSWORD}@localhost`],
  ])('and the password is in none of the message, the details and the cause: %s', (_name, text) => {
    const error = failureOf(() => parseConnectionString(text, 'DATABASE_OWNER_URL'));

    // The error of Node's URL parser keeps the whole text in "input".
    // It must not travel along as the cause.
    expect(error.cause).toBeUndefined();
    expect(everythingShownOf(error)).not.toContain(PASSWORD);
  });

  test("the URL parser's own error would have shown it, which is why it is dropped", () => {
    let thrown: unknown;
    try {
      new URL(`postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme`);
    } catch (error) {
      thrown = error;
    }

    expect(everythingShownOf(thrown)).toContain(PASSWORD);
  });
});
