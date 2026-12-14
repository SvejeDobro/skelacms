import {
  bootstrapDatabase,
  loginUserSql,
  OWNER_URL_VARIABLE,
  readDatabaseSettings,
} from '@skelacms/core';
import { UsageError } from '@skelacms/core/internal';

import type { CliIo } from './cli-io.ts';

export interface DbBootstrapOptions {
  readonly rolePrefix: string | undefined;
}

/**
 * `skelacms db bootstrap`: prepares an empty database for an installation
 * (plan repository, ADR 0046).
 *
 * The connection string comes from the environment only. On the command
 * line it would be in the shell history and in the process list, password
 * included.
 *
 * @returns the exit code
 */
export async function dbBootstrap(options: DbBootstrapOptions, io: CliIo): Promise<number> {
  const connectionString = io.env[OWNER_URL_VARIABLE];
  if (connectionString === undefined || connectionString === '') {
    throw new UsageError(
      `Set ${OWNER_URL_VARIABLE} to the connection string of the user that deploys: it owns the database and may create roles. No superuser is needed.`,
    );
  }

  const result = await bootstrapDatabase({
    connectionString,
    rolePrefix: options.rolePrefix,
    // The owner's connection carries the strongest credentials there are:
    // the same rule for TLS as for the server (ADR 0104).
    settings: readDatabaseSettings(io.env),
  });
  const sql = loginUserSql(result);

  io.out(
    result.alreadyDone
      ? `The database ${result.database} was set up before and is as it should be. Nothing was changed.`
      : `The database ${result.database} is set up: the schemas content, published and cms, and three roles that cannot log in.`,
  );
  io.out('');
  io.out(`  owner role     ${result.roles.owner}   (migrations act as it)`);
  io.out(`  admin role     ${result.roles.admin}   (the server)`);
  io.out(`  delivery role  ${result.roles.delivery}   (the delivery API)`);
  io.out('');
  io.out('The server needs two users that can log in. This tool creates none and never');
  io.out(
    `handles a password. Run this yourself, as ${result.deployUser}; the names are a suggestion:`,
  );
  io.out('');
  for (const line of sql.serverUsers) io.out(`  ${line}`);
  io.out('');
  io.out('Then set each password in psql, which sends a hash and not the password:');
  io.out('');
  io.out(`  \\password ${sql.adminUser}`);
  io.out(`  \\password ${sql.deliveryUser}`);
  io.out('');
  io.out('Do not use CREATE ROLE ... PASSWORD or ALTER ROLE ... PASSWORD: the statement,');
  io.out('with the password in it, can end up in the server log and in the history of psql.');
  io.out('');
  io.out(`The server connects as ${sql.adminUser} (DATABASE_ADMIN_URL) and the delivery API as`);
  io.out(`${sql.deliveryUser} (DATABASE_DELIVERY_URL). Neither may be a member of any other role.`);
  io.out('');
  io.out('To let another user deploy:');
  io.out('');
  for (const line of sql.anotherDeployUser) io.out(`  ${line}`);
  return 0;
}
