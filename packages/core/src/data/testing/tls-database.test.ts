import { describe, expect, test } from 'vitest';

import { tlsDatabaseFrom } from './tls-database.ts';

const BOTH = {
  DATABASE_TLS_URL: 'postgres://dev:dev@localhost:5433/dev',
  DATABASE_TLS_CA_FILE: '/tmp/ca.pem',
};

describe('where the PostgreSQL of the TLS tests is', () => {
  test('both variables give it, in CI and outside', () => {
    const expected = { url: BOTH.DATABASE_TLS_URL, caFile: BOTH.DATABASE_TLS_CA_FILE };

    expect(tlsDatabaseFrom(BOTH)).toEqual(expected);
    expect(tlsDatabaseFrom({ ...BOTH, CI: 'true' })).toEqual(expected);
  });

  test('on a development machine the tests may be skipped', () => {
    expect(tlsDatabaseFrom({})).toBeUndefined();
    expect(tlsDatabaseFrom({ CI: '' })).toBeUndefined();
    expect(tlsDatabaseFrom({ CI: 'false' })).toBeUndefined();
    expect(tlsDatabaseFrom({ DATABASE_TLS_URL: '', DATABASE_TLS_CA_FILE: '' })).toBeUndefined();
  });

  test.each([
    {},
    { DATABASE_TLS_URL: BOTH.DATABASE_TLS_URL },
    { DATABASE_TLS_CA_FILE: BOTH.DATABASE_TLS_CA_FILE },
    { DATABASE_TLS_URL: '', DATABASE_TLS_CA_FILE: '' },
  ])('in CI they are never skipped: %j fails', (variables) => {
    for (const ci of ['true', '1', 'yes']) {
      expect(() => tlsDatabaseFrom({ ...variables, CI: ci })).toThrow('must be set in CI');
    }
  });

  test('one variable without the other is a mistake everywhere', () => {
    expect(() => tlsDatabaseFrom({ DATABASE_TLS_URL: BOTH.DATABASE_TLS_URL })).toThrow(
      'Only one of',
    );
    expect(() => tlsDatabaseFrom({ DATABASE_TLS_CA_FILE: '/tmp/ca.pem' })).toThrow('Only one of');
  });
});
