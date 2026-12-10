import { Client, escapeIdentifier, escapeLiteral } from 'pg';

/**
 * A database of its own for one integration test file, with a user that
 * deploys it and users that log in as each role.
 *
 * **Connections here are role-specific.** A test that proves a grant or a
 * refusal connects as the user it is about. The superuser appears under its
 * own name, `asSuperuser`, and is for setup and for looking at the catalog
 * only: a superuser passes every privilege check, so a security test run as
 * one passes for the wrong reason.
 */
export interface TestInstallation {
  /** The name of the database, and the prefix of every role made for this test. */
  readonly name: string;
  /** The connection string of the user that deploys: owns the database, may create roles, is no superuser. */
  readonly deployUrl: string;
  /** Runs SQL as the user that deploys. */
  readonly asDeployUser: <Row extends object = Record<string, unknown>>(
    sql: string,
  ) => Promise<Row[]>;
  /** Runs SQL in the test database as the development superuser. For setup and for reading the catalog. */
  readonly asSuperuser: <Row extends object = Record<string, unknown>>(
    sql: string,
  ) => Promise<Row[]>;
  /**
   * Creates a user that can log in, **as the user that deploys**, and
   * returns its connection string.
   *
   * @param suffix the user is named `<name>_<suffix>`
   * @param memberOf the roles it becomes a member of, with inheritance
   */
  readonly createLoginUser: (suffix: string, memberOf?: readonly string[]) => Promise<string>;
  /** The connection string of another database in this test, made by `createDatabase`. */
  readonly urlOf: (user: string, database?: string) => string;
  /** Creates one more database, owned by the given user. */
  readonly createDatabase: (database: string, owner: string) => Promise<void>;
  /** Opens a connection that is closed when the installation is disposed of. */
  readonly connect: (url: string) => Promise<Client>;
  /** Drops the databases and every role made for this test. */
  readonly dispose: () => Promise<void>;
}

/** Not a secret: test users live in a throwaway cluster on this machine or in CI. */
const TEST_PASSWORD = 'skelacms-test';

/**
 * @param name lowercase letters, digits and underscores. It must be unique
 *   among the integration test files, because roles are shared by the cluster.
 * @param otherDatabases names of further databases the test will create, so
 *   that what an interrupted run left behind is cleaned up first
 */
export async function createTestInstallation(
  name: string,
  otherDatabases: readonly string[] = [],
): Promise<TestInstallation> {
  const superuserUrl = process.env['DATABASE_URL'];
  if (superuserUrl === undefined || superuserUrl === '') {
    throw new Error('DATABASE_URL is not set. Integration tests need a real PostgreSQL database.');
  }
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`Not a usable test name: ${name}`);

  const deployUser = `${name}_deploy`;
  const databases = [name, ...otherDatabases];
  const opened: Client[] = [];

  const urlOf = (user: string, database: string = name): string => {
    const url = new URL(superuserUrl);
    url.username = encodeURIComponent(user);
    url.password = TEST_PASSWORD;
    url.pathname = `/${encodeURIComponent(database)}`;
    return url.toString();
  };

  const run = async <Row extends object>(url: string, sql: string): Promise<Row[]> => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      const result = await client.query<Row>(sql);
      return result.rows;
    } finally {
      await client.end();
    }
  };
  // Databases and roles belong to the cluster. They are made and dropped from
  // the development database, because a database cannot drop itself.
  const onCluster = <Row extends object>(sql: string): Promise<Row[]> =>
    run<Row>(superuserUrl, sql);

  const clean = async (): Promise<void> => {
    for (const database of databases) {
      await onCluster(`drop database if exists ${escapeIdentifier(database)} with (force)`);
    }
    // The user that deploys granted the memberships of the others, so it goes last.
    const roles = await onCluster<{ name: string }>(
      `select rolname as name from pg_roles
       where rolname like ${escapeLiteral(`${name.replaceAll('_', '\\_')}\\_%`)}
       order by (rolname = ${escapeLiteral(deployUser)}), rolname`,
    );
    for (const role of roles) {
      await onCluster(`drop role ${escapeIdentifier(role.name)}`);
    }
  };

  await clean();
  await onCluster(
    `create role ${escapeIdentifier(deployUser)} login createrole password ${escapeLiteral(TEST_PASSWORD)}`,
  );
  await onCluster(
    `create database ${escapeIdentifier(name)} owner ${escapeIdentifier(deployUser)}`,
  );

  const deployUrl = urlOf(deployUser);
  return {
    name,
    deployUrl,
    urlOf,
    asSuperuser: (sql) => {
      const url = new URL(superuserUrl);
      url.pathname = `/${encodeURIComponent(name)}`;
      return run(url.toString(), sql);
    },
    asDeployUser: (sql) => run(deployUrl, sql),
    createLoginUser: async (suffix, memberOf = []) => {
      const user = `${name}_${suffix}`;
      await run(
        deployUrl,
        `create role ${escapeIdentifier(user)} login password ${escapeLiteral(TEST_PASSWORD)}`,
      );
      for (const role of memberOf) {
        await run(
          deployUrl,
          `grant ${escapeIdentifier(role)} to ${escapeIdentifier(user)} with inherit true`,
        );
      }
      return urlOf(user);
    },
    createDatabase: async (database, owner) => {
      await onCluster(
        `create database ${escapeIdentifier(database)} owner ${escapeIdentifier(owner)}`,
      );
    },
    connect: async (url) => {
      const client = new Client({ connectionString: url });
      await client.connect();
      opened.push(client);
      return client;
    },
    dispose: async () => {
      for (const client of opened) {
        await client.end();
      }
      await clean();
    },
  };
}
