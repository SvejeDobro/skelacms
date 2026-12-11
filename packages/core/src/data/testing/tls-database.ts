/** The variable with the connection string of a PostgreSQL that has TLS, for the TLS tests. */
export const TLS_URL_VARIABLE = 'DATABASE_TLS_URL';
/** The variable with the path of the authority that signed that server's certificate. */
export const TLS_CA_FILE_VARIABLE = 'DATABASE_TLS_CA_FILE';

/** A PostgreSQL with TLS whose certificate names "localhost" and no address. */
export interface TlsDatabase {
  /** The development superuser on that server, at `localhost`. */
  readonly url: string;
  readonly caFile: string;
}

/**
 * Where the PostgreSQL of the TLS tests is, from the given variables.
 *
 * On a development machine the tests may be skipped: without the two
 * variables this returns `undefined`. In CI they are never skipped
 * without a word: when `CI` is set and a variable is missing, this throws,
 * and the test file fails.
 *
 * @throws Error in CI when a variable is missing, and anywhere when only one of the two is set
 */
export function tlsDatabaseFrom(
  variables: Readonly<Record<string, string | undefined>>,
): TlsDatabase | undefined {
  const url = variables[TLS_URL_VARIABLE] ?? '';
  const caFile = variables[TLS_CA_FILE_VARIABLE] ?? '';
  if (url !== '' && caFile !== '') return { url, caFile };

  const inCi = (variables['CI'] ?? '') !== '' && variables['CI'] !== 'false';
  if (inCi) {
    throw new Error(
      `${TLS_URL_VARIABLE} and ${TLS_CA_FILE_VARIABLE} must be set in CI: the TLS tests are not skipped there. See scripts/ci/postgres-with-tls.sh.`,
    );
  }
  if (url !== '' || caFile !== '') {
    throw new Error(
      `Only one of ${TLS_URL_VARIABLE} and ${TLS_CA_FILE_VARIABLE} is set. Set both, or neither to skip the TLS tests.`,
    );
  }
  return undefined;
}

/** The PostgreSQL of the TLS tests, from the environment of the test run. */
export function tlsDatabase(): TlsDatabase | undefined {
  return tlsDatabaseFrom(process.env);
}
