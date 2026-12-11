import { inspect } from 'node:util';

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { openAdminDatabase } from './database.ts';
import type { DatabaseSettings } from './database-settings.ts';
import { type DatabaseAddress, parseConnectionString } from './parse-connection-string.ts';
import { queryFailed } from './query-failed.ts';
import { sessionIsEncrypted } from '../startup/startup-checks.ts';
import { withEnvironment } from './testing/driver-environment.ts';
import { tlsDatabase } from './testing/tls-database.ts';

// TLS to PostgreSQL, against a server with a certificate that an authority
// of our own signed (plan repository, ADR 0104, 0107). The certificate
// names "localhost" and no address.
//
// The server is on this machine, where TLS is not required, so every test
// asks for it with sslmode. The options are built by the same function as
// for a database on another host, which gets "verified" without asking:
// parse-connection-string.test.ts shows that, without a connection.
//
// The development superuser makes one user that can log in and has no
// rights, with a password that is found in no path and no name, so that
// "the error holds no password" means something. The tests connect as that
// user: their subject is the transport, not a grant.
//
// Without DATABASE_TLS_URL the tests are skipped on a development machine.
// In CI that is an error, thrown here, when the file is loaded.
const server = tlsDatabase();

const USER = 'skelatest_tls_user';
const PASSWORD = 'hunter2-s3cret-tls';
const NO_SETTINGS: DatabaseSettings = { withoutTls: false, caFile: undefined };

function address(
  host: string,
  parameters: Record<string, string>,
  settings: DatabaseSettings = NO_SETTINGS,
): DatabaseAddress {
  if (server === undefined) throw new Error('No server.');
  const url = new URL(server.url);
  url.hostname = host;
  url.username = USER;
  url.password = PASSWORD;
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  return parseConnectionString(url.href, 'the test', settings);
}

/** What the server says about the session it was asked over. */
async function sessionOf(
  target: DatabaseAddress,
): Promise<{ ssl: boolean; version: string | null }> {
  const client = await target.connect();
  try {
    const result = await client.query<{ ssl: boolean; version: string | null }>(
      'select ssl, version from pg_catalog.pg_stat_ssl where pid = pg_catalog.pg_backend_pid()',
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error('The server does not list this session.');
    return row;
  } finally {
    await client.end();
  }
}

async function refusal(target: DatabaseAddress): Promise<CmsError> {
  let client;
  try {
    client = await target.connect();
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  await client.end();
  throw new Error('Expected the connection to be refused, and it was made.');
}

const shown = (error: CmsError): string =>
  inspect(error, { depth: 20, showHidden: true }) + JSON.stringify(error) + String(error.stack);

describe.skipIf(server === undefined)('TLS to PostgreSQL (ADR 0104, 0107)', () => {
  const ca = server?.caFile ?? '';

  const asSuperuser = async (statement: string): Promise<void> => {
    const client = await parseConnectionString(server?.url ?? '', 'DATABASE_TLS_URL').connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    await asSuperuser(
      `drop role if exists ${USER}; create role ${USER} login password '${PASSWORD}'`,
    );
  });

  afterAll(async () => {
    await asSuperuser(`drop role if exists ${USER}`);
  });

  describe('verify-full', () => {
    test('with the authority the connection is made, and the server says it is encrypted', async () => {
      const target = address('localhost', { sslmode: 'verify-full', sslrootcert: ca });

      expect(target.tls).toBe('verified');
      const session = await sessionOf(target);
      expect(session.ssl).toBe(true);
      expect(['TLSv1.2', 'TLSv1.3']).toContain(session.version);
    });

    test('the authority may come from the setting of the environment instead', async () => {
      const target = address(
        'localhost',
        { sslmode: 'verify-full' },
        { withoutTls: false, caFile: ca },
      );

      expect((await sessionOf(target)).ssl).toBe(true);
    });

    test('without the authority the connection is refused, and the error holds no password', async () => {
      const error = await refusal(address('localhost', { sslmode: 'verify-full' }));

      expect(error.code).toBe('DB_CONNECTION_FAILED');
      expect(shown(error)).not.toContain(PASSWORD);
    });

    test('the name is checked: the same certificate is refused for 127.0.0.1, which it does not name', async () => {
      // Left to the driver this passes: it checks an address against "localhost".
      const error = await refusal(
        address('127.0.0.1', { sslmode: 'verify-full', sslrootcert: ca }),
      );

      expect(error.code).toBe('DB_CONNECTION_FAILED');
      expect(error.message).toMatch(/127\.0\.0\.1|altname|IP/i);
      expect(shown(error)).not.toContain(PASSWORD);
    });

    test('the unsafe setting does not weaken it', async () => {
      const unsafe = { withoutTls: true, caFile: undefined };

      expect((await refusal(address('localhost', { sslmode: 'verify-full' }, unsafe))).code).toBe(
        'DB_CONNECTION_FAILED',
      );
    });
  });

  describe('the environment (ADR 0107)', () => {
    test('PGSSLMODE=disable does not switch TLS off, and PGHOST does not move the check of the name', async () => {
      const hostile = { PGSSLMODE: 'disable', PGHOST: '127.0.0.1', PGSSLNEGOTIATION: 'postgres' };
      const target = address('localhost', { sslmode: 'verify-full', sslrootcert: ca });

      expect((await withEnvironment(hostile, () => sessionOf(target))).ssl).toBe(true);
      expect(
        (
          await withEnvironment(hostile, () =>
            refusal(address('localhost', { sslmode: 'verify-full' })),
          )
        ).code,
      ).toBe('DB_CONNECTION_FAILED');
    });

    test('PGSSLMODE=require does not switch TLS on where the string asks for none', async () => {
      const session = await withEnvironment({ PGSSLMODE: 'require' }, () =>
        sessionOf(address('localhost', {})),
      );

      expect(session.ssl).toBe(false);
    });
  });

  describe('what the startup asks of the database (ADR 0104)', () => {
    test.each([
      [{ sslmode: 'verify-full', sslrootcert: ca }, true],
      [{ sslmode: 'require' }, true],
      [{}, false],
      [{ sslmode: 'disable' }, false],
    ] as const)(
      'with %o the database says the session is encrypted: %s',
      async (parameters, expected) => {
        const client = await address('localhost', parameters).connect();
        try {
          expect(await sessionIsEncrypted(client)).toBe(expected);
        } finally {
          await client.end();
        }
      },
    );
  });

  describe('verify-ca', () => {
    test('checks the authority and not the name: 127.0.0.1 passes with the authority', async () => {
      const target = address('127.0.0.1', { sslmode: 'verify-ca', sslrootcert: ca });

      expect(target.tls).toBe('authority');
      expect((await sessionOf(target)).ssl).toBe(true);
    });

    test('without the authority the connection is refused', async () => {
      expect((await refusal(address('127.0.0.1', { sslmode: 'verify-ca' }))).code).toBe(
        'DB_CONNECTION_FAILED',
      );
    });
  });

  test('require encrypts without verifying anything', async () => {
    const target = address('127.0.0.1', { sslmode: 'require' });

    expect(target.tls).toBe('unverified');
    expect((await sessionOf(target)).ssl).toBe(true);
  });

  test.each([{}, { sslmode: 'disable' }, { sslmode: 'prefer' }])(
    'with %j the session is not encrypted, though the server offers TLS: the string says which it is',
    async (parameters) => {
      const target = address('localhost', parameters);

      expect(target.tls).toBe('none');
      expect((await sessionOf(target)).ssl).toBe(false);
    },
  );

  describe('a pool', () => {
    const viaPool = async (target: DatabaseAddress): Promise<boolean | CmsError> => {
      const database = openAdminDatabase(target, { max: 1 });
      try {
        const result = await sql<{ ssl: boolean }>`
          select ssl from pg_catalog.pg_stat_ssl where pid = pg_catalog.pg_backend_pid()`.execute(
          database.handle,
        );
        return result.rows[0]?.ssl ?? false;
      } catch (error) {
        return queryFailed(error);
      } finally {
        await database.close();
      }
    };

    test('is built from the same options: verified with the authority', async () => {
      expect(await viaPool(address('localhost', { sslmode: 'verify-full', sslrootcert: ca }))).toBe(
        true,
      );
    });

    test('refuses without the authority and for the wrong name, with no password in the error', async () => {
      for (const target of [
        address('localhost', { sslmode: 'verify-full' }),
        address('127.0.0.1', { sslmode: 'verify-full', sslrootcert: ca }),
      ]) {
        const error = await viaPool(target);

        expect(error).toBeInstanceOf(CmsError);
        expect((error as CmsError).code).toBe('DB_QUERY_FAILED');
        expect(shown(error as CmsError)).not.toContain(PASSWORD);
      }
    });
  });
});
