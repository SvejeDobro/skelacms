import { parseArgs } from 'node:util';

import { CmsError } from '@skelacms/core';
import { UsageError } from '@skelacms/core/internal';

import type { CliIo } from './cli-io.ts';
import { dbBootstrap } from './db-bootstrap.ts';
import { dbGenerate } from './db-generate.ts';
import { dbMigrate } from './db-migrate.ts';
import { schemaCheck } from './schema-check.ts';
import { schemaLock } from './schema-lock.ts';

const HELP = `skelacms schema check   Checks the collection definitions, the schema lockfile and the
                        migration files, and that no migration is missing. Needs no
                        database and writes nothing. This is the command for CI.
skelacms schema lock    Fills in missing ids and writes schema.lock.json.
skelacms db bootstrap   Prepares an empty database: three roles that cannot log in, the
                        schemas content, published and cms. Safe to run again.
                        Connects with DATABASE_OWNER_URL, as a user that owns the
                        database and may create roles. Needs no superuser.
skelacms db generate    Writes the next migration and its snapshot into the folder
                        "migrations", from the difference between the definitions and
                        the last snapshot. Needs no database. Drops a column or a
                        table only for an id retired with "schema lock --retire".
skelacms db migrate     Applies the pending migrations from the folder "migrations",
                        each in a transaction of its own, and records them. First
                        checks that the files of applied migrations are unchanged
                        and that the tables are what the last one describes; a
                        database changed by hand is refused. Safe to run again.
                        Gives up when it cannot get a lock in time; see --lock-timeout.
                        Connects with DATABASE_OWNER_URL, as "db bootstrap" does.

Every command but "db bootstrap" works on a project: the folder of its
configuration, skelacms.config.ts, with schema.lock.json and the folder
"migrations" next to it. The configuration names the locales and imports
the collections. It is read as text and never run.

A database on another host is reached over verified TLS only. Its certificate
authority is named with sslrootcert in the connection string or with
SKELACMS_DATABASE_CA_FILE. Only SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS=true
accepts such a database without verified TLS.

Options for the schema commands, "db generate" and "db migrate":
  --config <path>     The configuration of the project. Default:
                      skelacms.config.ts in the folder the command runs in.

Options for the schema commands:
  --retire <id>       Only with "schema lock". Confirms that a deleted field or
                      collection is retired. Can be repeated. Cannot be undone:
                      a retired id is never used again.

Options for "db generate":
  --name <name>       The short name in the file names: --name add_teaser gives
                      0002_add_teaser.sql. Default: "initial" for the first
                      migration, "update" after it.

Options for "db bootstrap":
  --role-prefix <p>   The prefix of the role names: <p>_owner, <p>_admin, <p>_delivery.
                      Default: the name of the database. Fixed after the first run.

Options for "db migrate":
  --print-sql         Applies nothing. Makes the same checks and prints the SQL of
                      the pending migrations, with the role names of this database
                      filled in: a migration file names roles by placeholder.
  --lock-timeout <s>  How many seconds a migration waits for a lock, on a table or
                      on another run, before it gives up and is rolled back.
                      A whole number from 1 to 3600. Default: 10. A migration that
                      waits for a table holds up every query that comes after it.

  -h, --help          Shows this text.

Exit codes: 0 everything is in order, 1 problems were found, 2 the command was not understood.`;

/**
 * Runs the `skelacms` command line tool (plan repository, ADR 0044, 0093).
 *
 * @param args the arguments after the command name
 * @returns the exit code
 */
export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args: [...args],
        allowPositionals: true,
        strict: true,
        options: {
          config: { type: 'string' },
          retire: { type: 'string', multiple: true, default: [] },
          'role-prefix': { type: 'string' },
          'print-sql': { type: 'boolean', default: false },
          'lock-timeout': { type: 'string' },
          name: { type: 'string' },
          help: { type: 'boolean', short: 'h', default: false },
        },
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const { values, positionals } = parsed;

    if (values.help || positionals.length === 0) {
      io.out(HELP);
      return 0;
    }

    const command = positionals.join(' ');
    if (command === 'db bootstrap') {
      if (values.config !== undefined || values.retire.length > 0 || values.name !== undefined) {
        throw new UsageError('"db bootstrap" takes --role-prefix and no other option.');
      }
      if (values['print-sql'] || values['lock-timeout'] !== undefined) {
        throw new UsageError('--print-sql and --lock-timeout work only with "db migrate".');
      }
      return await dbBootstrap({ rolePrefix: values['role-prefix'] }, io);
    }
    if (command === 'db migrate') {
      if (
        values.retire.length > 0 ||
        values.name !== undefined ||
        values['role-prefix'] !== undefined
      ) {
        throw new UsageError(
          '"db migrate" takes --config, --print-sql and --lock-timeout and no other option.',
        );
      }
      const timeout = values['lock-timeout'];
      if (timeout !== undefined && (!/^[1-9][0-9]{0,3}$/.test(timeout) || Number(timeout) > 3600)) {
        throw new UsageError(
          '--lock-timeout is a whole number of seconds from 1 to 3600: --lock-timeout 30',
        );
      }
      return await dbMigrate(
        {
          config: values.config,
          printSql: values['print-sql'],
          lockTimeoutSeconds: timeout === undefined ? undefined : Number(timeout),
        },
        io,
      );
    }
    if (values['print-sql'] || values['lock-timeout'] !== undefined) {
      throw new UsageError('--print-sql and --lock-timeout work only with "db migrate".');
    }
    if (command !== 'schema check' && command !== 'schema lock' && command !== 'db generate') {
      throw new UsageError(`There is no command "${command}".`);
    }
    if (values['role-prefix'] !== undefined) {
      throw new UsageError('--role-prefix works only with "db bootstrap".');
    }

    if (command === 'db generate') {
      if (values.retire.length > 0) {
        throw new UsageError(
          '--retire works only with "schema lock". Retire the id there first; "db generate" then writes the drop.',
        );
      }
      return dbGenerate({ config: values.config, name: values.name }, io);
    }
    if (values.name !== undefined) {
      throw new UsageError('--name works only with "db generate".');
    }
    if (command === 'schema check') {
      if (values.retire.length > 0) {
        throw new UsageError(
          '--retire works only with "schema lock". The check never retires anything.',
        );
      }
      return schemaCheck({ config: values.config }, io);
    }
    return schemaLock({ config: values.config, retire: values.retire }, io);
  } catch (error) {
    if (error instanceof CmsError) {
      // An expected failure: the code as it is, because tools and people
      // search by it, and the message. No stack and no cause.
      io.err(`${error.code}: ${error.message}`);
      return 1;
    }
    if (!(error instanceof UsageError)) throw error;
    io.err(error.message);
    io.err('');
    io.err('Run "skelacms --help" to see the commands and their options.');
    return 2;
  }
}
