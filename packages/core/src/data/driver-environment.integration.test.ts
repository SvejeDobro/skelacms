import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import {
  ADMIN_LIMITS,
  DELIVERY_LIMITS,
  openAdminDatabase,
  openDeliveryDatabase,
} from './database.ts';
import { type DatabaseAddress, parseConnectionString } from './parse-connection-string.ts';
import { withEnvironment } from './testing/driver-environment.ts';
import { createTestInstallation, type TestInstallation } from './testing/test-installation.ts';

// The environment cannot change a connection (plan repository, ADR 0107).
// The driver reads a PG* variable for every setting it is not given; here
// every such variable is set to something that would move the connection,
// weaken it or break it, and the session is the same as without them.
//
// The connection is the development superuser's, because one of the
// variables asks for a replication connection, which only a role with
// that right would get. The subject is the transport, not a grant.

const NAME = 'skelatest_driverenv';

/** Every variable the driver reads for a setting it was not given, with a value that would change a connection or break it. */
const HOSTILE_DRIVER_ENVIRONMENT: Readonly<Record<string, string>> = {
  PGHOST: 'db.example.com',
  PGPORT: '9',
  PGUSER: 'somebody_else',
  PGDATABASE: 'another_database',
  PGPASSWORD: 'a-password-from-the-environment',
  PGSSLMODE: 'require',
  PGSSLNEGOTIATION: 'direct',
  PGOPTIONS: '-c search_path=evil -c statement_timeout=0 -c lock_timeout=0 -c work_mem=77MB',
  PGAPPNAME: 'from_the_environment',
  PGCLIENT_ENCODING: 'LATIN1',
  PGREPLICATION: 'database',
  PGCONNECT_TIMEOUT: '1',
};

interface Session {
  readonly user: string;
  readonly database: string;
  readonly searchPath: string;
  readonly workMem: string;
  readonly statementTimeout: string;
  readonly lockTimeout: string;
  readonly idleTimeout: string;
  readonly encoding: string;
  readonly applicationName: string;
  readonly backendType: string;
  readonly ssl: boolean;
  /** Read by the driver in the encoding it believes the connection has. */
  readonly text: string;
}

const SESSION = sql<Session>`
  select current_user as "user",
         pg_catalog.current_database() as "database",
         pg_catalog.current_setting('search_path') as "searchPath",
         pg_catalog.current_setting('work_mem') as "workMem",
         pg_catalog.current_setting('statement_timeout') as "statementTimeout",
         pg_catalog.current_setting('lock_timeout') as "lockTimeout",
         pg_catalog.current_setting('idle_in_transaction_session_timeout') as "idleTimeout",
         pg_catalog.current_setting('client_encoding') as "encoding",
         pg_catalog.current_setting('application_name') as "applicationName",
         (select backend_type from pg_catalog.pg_stat_activity
           where pid = pg_catalog.pg_backend_pid()) as "backendType",
         (select ssl from pg_catalog.pg_stat_ssl
           where pid = pg_catalog.pg_backend_pid()) as "ssl",
         ${'čćžšđ ČĆŽŠĐ'}::text as "text"`;

/** The same statement as text, for a connection that is not a pool's. Compiling it connects to nothing. */
async function sessionText(): Promise<string> {
  const database = openAdminDatabase(address);
  try {
    return SESSION.compile(database.handle).sql;
  } finally {
    await database.close();
  }
}

let installation: TestInstallation;
let address: DatabaseAddress;

async function sessionOfConnection(): Promise<Session> {
  const client = await address.connect();
  try {
    const row = (await client.query<Session>(await sessionText(), ['čćžšđ ČĆŽŠĐ'])).rows[0];
    if (row === undefined) throw new Error('No row.');
    return row;
  } finally {
    await client.end();
  }
}

async function sessionOfPool(kind: 'admin' | 'delivery'): Promise<Session> {
  const database =
    kind === 'admin'
      ? openAdminDatabase(address, { max: 1 })
      : openDeliveryDatabase(address, { max: 1 });
  try {
    const row = (await SESSION.execute(database.handle)).rows[0];
    if (row === undefined) throw new Error('No row.');
    return row;
  } finally {
    await database.close();
  }
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  address = parseConnectionString(installation.superuserUrl, 'the test');
});

afterAll(async () => {
  await installation.dispose();
});

describe('the environment cannot change a connection (ADR 0107)', () => {
  test('a connection of a command is the same session with every PG* variable set against it', async () => {
    const plain = await sessionOfConnection();
    const hostile = await withEnvironment(HOSTILE_DRIVER_ENVIRONMENT, sessionOfConnection);

    expect(hostile).toEqual(plain);
    expect(hostile).toMatchObject({
      user: address.user,
      database: address.database,
      encoding: 'UTF8',
      applicationName: 'skelacms',
      backendType: 'client backend',
      ssl: false,
      text: 'čćžšđ ČĆŽŠĐ',
    });
    // The search path is the server's own, not the one of PGOPTIONS (ADR 0026).
    expect(hostile.searchPath).not.toContain('evil');
    expect(hostile.workMem).not.toBe('77MB');
  });

  test.each(['admin', 'delivery'] as const)(
    'a connection of the %s pool is the same session, and its limits are those of ADR 0096',
    async (kind) => {
      const limits = kind === 'admin' ? ADMIN_LIMITS : DELIVERY_LIMITS;
      const plain = await sessionOfPool(kind);
      const hostile = await withEnvironment(HOSTILE_DRIVER_ENVIRONMENT, () => sessionOfPool(kind));

      expect(hostile).toEqual(plain);
      expect(hostile).toMatchObject({
        statementTimeout: `${limits.statementTimeoutMs / 1000}s`,
        lockTimeout: `${limits.lockTimeoutMs / 1000}s`,
        idleTimeout: `${limits.idleInTransactionTimeoutMs / 1000}s`,
        backendType: 'client backend',
      });
      expect(hostile.searchPath).not.toContain('evil');
      expect(hostile.workMem).not.toBe('77MB');
    },
  );

  test('a connection string without a password has none: PGPASSWORD does not supply it', async () => {
    const url = new URL(installation.superuserUrl);
    const password = decodeURIComponent(url.password);
    url.password = '';
    const withoutPassword = parseConnectionString(url.href, 'the test');

    const outcome = await withEnvironment({ PGPASSWORD: password }, () =>
      withoutPassword.connect().then(
        async (client) => {
          await client.end();
          return 'connected';
        },
        (error: unknown) => error,
      ),
    );

    expect(outcome).toBeInstanceOf(CmsError);
    expect((outcome as CmsError).code).toBe('DB_CONNECTION_FAILED');
  });

  test('the name a connection gives itself comes from the string, or is "skelacms"', async () => {
    const named = parseConnectionString(
      `${installation.superuserUrl}?application_name=the_shop`,
      'the test',
    );
    const client = await withEnvironment(HOSTILE_DRIVER_ENVIRONMENT, () => named.connect());
    try {
      const result = await client.query<{ name: string }>(
        "select pg_catalog.current_setting('application_name') as name",
      );
      expect(result.rows).toEqual([{ name: 'the_shop' }]);
    } finally {
      await client.end();
    }
  });
});
