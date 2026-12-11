import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';

/** The setting that accepts a database on another host without verified TLS (plan repository, ADR 0104). The name is the warning. */
export const WITHOUT_TLS_VARIABLE = 'SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS';
/** The file with the certificate authority of the database, for every connection that names none of its own. */
export const CA_FILE_VARIABLE = 'SKELACMS_DATABASE_CA_FILE';

/** What the environment says about every connection to the database. */
export interface DatabaseSettings {
  /** A database on another host may be reached without verified TLS. */
  readonly withoutTls: boolean;
  /** The path of a file with the certificate authority, when one is named. */
  readonly caFile: string | undefined;
}

/** What holds when the environment says nothing. */
export const DEFAULT_DATABASE_SETTINGS: DatabaseSettings = { withoutTls: false, caFile: undefined };

/**
 * Reads the two settings of the database connections from the variables
 * of the environment, which are passed in (ADR 0094). The server and the
 * commands read them the same way.
 *
 * @throws CmsError `SERVER_INVALID_ENVIRONMENT`, with every problem and no value of a variable
 */
export function readDatabaseSettings(
  variables: Readonly<Record<string, string | undefined>>,
): DatabaseSettings {
  const problems: { variable: string; message: string }[] = [];

  const withoutTls = variables[WITHOUT_TLS_VARIABLE];
  if (withoutTls !== undefined && withoutTls !== 'true' && withoutTls !== 'false') {
    problems.push({
      variable: WITHOUT_TLS_VARIABLE,
      message: `${WITHOUT_TLS_VARIABLE} is "true" or "false". Without the variable a database on another host is reached over verified TLS only.`,
    });
  }
  const caFile = variables[CA_FILE_VARIABLE];
  if (caFile === '') {
    problems.push({
      variable: CA_FILE_VARIABLE,
      message: `${CA_FILE_VARIABLE} is set and empty. It is the path of a file with a certificate authority; leave the variable out to use the authorities of the system.`,
    });
  }
  if (problems.length > 0) {
    throw new CmsError(
      ERROR_CODES.SERVER_INVALID_ENVIRONMENT,
      `The environment cannot be used: ${problems.map((problem) => problem.message).join(' ')}`,
      { details: { problems } },
    );
  }
  return { withoutTls: withoutTls === 'true', caFile };
}
