import { Client, Pool } from 'pg';

import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import { textWithoutSecrets, withoutSecrets } from '../errors/without-secrets.ts';

/** Where a database is and who connects to it, without the password. */
export interface DatabaseAddress {
  /** The connection string with the password and the parameters left out. Safe to print. */
  readonly redacted: string;
  readonly database: string;
  readonly user: string;
  /** Opens a connection. The caller ends it. */
  readonly connect: () => Promise<Client>;
  /**
   * Opens a pool of connections, for the server. Nothing connects until the
   * first query. The caller ends it.
   */
  readonly openPool: (options?: PoolOptions) => Pool;
  /** A copy of an error from this connection that is safe to keep as a cause. */
  readonly withoutSecrets: (error: unknown) => Error;
}

export interface PoolOptions {
  /** The most connections the pool opens. The default is 10. */
  readonly max?: number;
}

/**
 * Reads a connection string. **This is the only function that does**
 * (plan repository, ADR 0048), so it is the only place where a database
 * password is in our hands.
 *
 * The password stays inside this function's closure. It is not a property
 * of what is returned, so printing or serializing the address cannot show it.
 *
 * @param from where the string came from, for messages: the name of the environment variable
 * @throws CmsError `DB_INVALID_CONNECTION_STRING`, without the text and without a cause:
 *   the error of the URL parser holds the whole string, password included
 */
export function parseConnectionString(text: string, from: string): DatabaseAddress {
  const invalid = (why: string): CmsError =>
    new CmsError(
      ERROR_CODES.DB_INVALID_CONNECTION_STRING,
      `${from} is not a connection string this tool can use: ${why}. It must look like postgres://user@host:5432/database.`,
      { details: { from } },
    );

  let url: URL;
  let user: string;
  let database: string;
  let password: string;
  try {
    url = new URL(text);
    user = decodeURIComponent(url.username);
    database = decodeURIComponent(url.pathname.slice(1));
    password = decodeURIComponent(url.password);
  } catch {
    // Deliberately without the original error: it carries the text.
    throw invalid('it is not a valid URL');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw invalid('it does not start with postgres://');
  }
  if (user === '') throw invalid('it names no user');
  if (database === '') throw invalid('it names no database');

  const redacted = `postgres://${url.username}${url.password === '' ? '' : ':***'}@${url.host}${url.pathname}`;
  const secrets = [
    text,
    url.password,
    password,
    ...[...url.searchParams].flatMap(([key, value]) => (/pass/i.test(key) ? [value] : [])),
  ];
  const safe = (error: unknown): Error => withoutSecrets(error, secrets);

  return {
    redacted,
    database,
    user,
    withoutSecrets: safe,
    openPool: (options = {}) => {
      let pool: Pool;
      try {
        pool = new Pool({ connectionString: text, max: options.max ?? 10 });
      } catch {
        // As below: the driver's error may quote the string.
        throw invalid('the database driver cannot read it');
      }
      // A connection that breaks while it is idle reports here. Without a
      // listener Node would end the process, and the error could be printed
      // with the connection's settings. The query that next needs a
      // connection fails in its own right.
      pool.on('error', () => undefined);
      return pool;
    },
    connect: async () => {
      let client: Client;
      try {
        client = new Client({ connectionString: text });
      } catch {
        // The driver parses the string once more, and its error may quote it.
        throw invalid('the database driver cannot read it');
      }
      try {
        await client.connect();
      } catch (error) {
        const cause = safe(error);
        throw new CmsError(
          ERROR_CODES.DB_CONNECTION_FAILED,
          `Could not connect to ${redacted} (${from}): ${textWithoutSecrets(cause.message, secrets)}`,
          { details: { from, target: redacted }, cause },
        );
      }
      return client;
    },
  };
}
