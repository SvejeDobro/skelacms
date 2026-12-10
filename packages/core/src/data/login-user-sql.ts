import { escapeIdentifier } from 'pg';

import type { BootstrapResult } from './bootstrap-database.ts';

/** SQL for the operator to run. The bootstrap never runs it (plan repository, ADR 0046). */
export interface LoginUserSql {
  /** The user the server connects as, for `DATABASE_ADMIN_URL`. */
  readonly adminUser: string;
  /** The user the delivery API connects as, for `DATABASE_DELIVERY_URL`. */
  readonly deliveryUser: string;
  /** Creates the two users and makes each a member of its role. */
  readonly serverUsers: readonly string[];
  /** Lets one more user deploy. `<user>` stands for its name. */
  readonly anotherDeployUser: readonly string[];
}

/**
 * The SQL that creates the users the server logs in as.
 *
 * **It contains no password, and no place for one.** `CREATE ROLE ...
 * PASSWORD` ends up in the server log when statements are logged, and in the
 * history of psql. The password is set with `\password` in psql, which sends
 * a hash.
 *
 * The membership is `WITH INHERIT TRUE`, said out loud: the server does not
 * `SET ROLE`, so a membership without inheritance would give it nothing.
 */
export function loginUserSql(result: BootstrapResult): LoginUserSql {
  const prefix = result.roles.owner.slice(0, -'_owner'.length);
  const adminUser = `${prefix}_server`;
  const deliveryUser = `${prefix}_site`;
  return {
    adminUser,
    deliveryUser,
    serverUsers: [
      `CREATE ROLE ${escapeIdentifier(adminUser)} LOGIN;`,
      `GRANT ${escapeIdentifier(result.roles.admin)} TO ${escapeIdentifier(adminUser)} WITH INHERIT TRUE;`,
      `CREATE ROLE ${escapeIdentifier(deliveryUser)} LOGIN;`,
      `GRANT ${escapeIdentifier(result.roles.delivery)} TO ${escapeIdentifier(deliveryUser)} WITH INHERIT TRUE;`,
    ],
    anotherDeployUser: [
      `GRANT ${escapeIdentifier(result.roles.owner)} TO <user> WITH SET TRUE, INHERIT FALSE;`,
      `GRANT CONNECT ON DATABASE ${escapeIdentifier(result.database)} TO <user>;`,
    ],
  };
}
