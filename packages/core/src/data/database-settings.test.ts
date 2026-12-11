import { inspect } from 'node:util';

import { describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { DEFAULT_DATABASE_SETTINGS, readDatabaseSettings } from './database-settings.ts';

function refusal(variables: Record<string, string | undefined>): CmsError {
  try {
    readDatabaseSettings(variables);
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

describe('the settings of the database connections (ADR 0104)', () => {
  test("nothing set: verified TLS is not waived and the authorities are the system's", () => {
    expect(readDatabaseSettings({})).toEqual({ withoutTls: false, caFile: undefined });
    expect(DEFAULT_DATABASE_SETTINGS).toEqual({ withoutTls: false, caFile: undefined });
  });

  test('the unsafe setting is on only for exactly "true"', () => {
    expect(readDatabaseSettings({ SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS: 'true' }).withoutTls).toBe(
      true,
    );
    expect(readDatabaseSettings({ SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS: 'false' }).withoutTls).toBe(
      false,
    );
  });

  test.each(['1', 'yes', 'TRUE', 'True', 'on', '', ' true', '0'])(
    'the unsafe setting as %j is refused, not read as off or on',
    (value) => {
      const error = refusal({ SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS: value });

      expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
      expect(error.details).toMatchObject({
        problems: [{ variable: 'SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS' }],
      });
    },
  );

  test('the authority file is a path, passed on as it is', () => {
    expect(readDatabaseSettings({ SKELACMS_DATABASE_CA_FILE: '/etc/ssl/db-ca.pem' }).caFile).toBe(
      '/etc/ssl/db-ca.pem',
    );
  });

  test('an empty authority file is refused, and every problem is reported without a value', () => {
    const SECRET = 'hunter2-s3cret';
    const error = refusal({
      SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS: SECRET,
      SKELACMS_DATABASE_CA_FILE: '',
    });

    expect((error.details as { problems: unknown[] }).problems).toHaveLength(2);
    expect(inspect(error, { depth: 20 }) + JSON.stringify(error)).not.toContain(SECRET);
  });

  test('no other variable is read', () => {
    expect(
      readDatabaseSettings({ PGSSLMODE: 'disable', NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
    ).toEqual(DEFAULT_DATABASE_SETTINGS);
  });
});
