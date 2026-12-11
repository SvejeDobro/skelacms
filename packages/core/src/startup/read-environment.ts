import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';

/** What the server runs as (plan repository, ADR 0094). */
export type EnvironmentName = 'development' | 'test' | 'production';

const NAMES: readonly EnvironmentName[] = ['development', 'test', 'production'];

/** The variable that says what the server runs as. `NODE_ENV` is never read. */
export const ENV_VARIABLE = 'SKELACMS_ENV';
/** The variable that says whether the server applies pending migrations when it starts (ADR 0047). */
export const MIGRATE_ON_START_VARIABLE = 'SKELACMS_MIGRATE_ON_START';

/**
 * What the server was told by its environment, read once at startup.
 * Everything else receives this value; nothing reads the environment later
 * and nothing keeps it in a global.
 */
export interface ServerEnvironment {
  readonly name: EnvironmentName;
  /**
   * The only question code asks about the environment. `test` is as strict
   * as `production` in every rule, so nothing ever asks "is this not
   * production".
   */
  readonly isDevelopment: boolean;
  /** Whether pending migration files are applied at startup. Never generated: that is `skelacms db generate`. */
  readonly migrateOnStart: boolean;
}

/** One variable whose value is not accepted. The value itself is never repeated: it may be a secret pasted into the wrong line. */
export interface EnvironmentProblem {
  readonly variable: string;
  readonly message: string;
}

/**
 * Reads what the server needs from the environment (plan repository,
 * ADR 0094). The variables are passed in: the entry file of a command is
 * the place that touches `process.env`, and a lint rule keeps it that way.
 *
 * Every variable has a closed list of values and a safe default. A value
 * outside the list stops the server: `dev`, `Production` and the empty
 * string are errors, not production and not development. A typo must be
 * loud.
 *
 * @throws CmsError `SERVER_INVALID_ENVIRONMENT`, with every problem in its details and no value of a variable
 */
export function readEnvironment(
  variables: Readonly<Record<string, string | undefined>>,
): ServerEnvironment {
  const problems: EnvironmentProblem[] = [];

  // Not set means production: a host that sets nothing runs the strict rules.
  const given = variables[ENV_VARIABLE];
  const name = given === undefined ? 'production' : NAMES.find((candidate) => candidate === given);
  if (name === undefined) {
    problems.push({
      variable: ENV_VARIABLE,
      message: `${ENV_VARIABLE} is "development", "test" or "production", written exactly so. Without the variable the server runs as production.`,
    });
  }
  const isDevelopment = name === 'development';

  const migrate = variables[MIGRATE_ON_START_VARIABLE];
  if (migrate !== undefined && migrate !== 'true' && migrate !== 'false') {
    problems.push({
      variable: MIGRATE_ON_START_VARIABLE,
      message: `${MIGRATE_ON_START_VARIABLE} is "true" or "false". Without the variable the server migrates at startup in development only.`,
    });
  }

  if (name === undefined || problems.length > 0) {
    throw new CmsError(
      ERROR_CODES.SERVER_INVALID_ENVIRONMENT,
      `The server does not start: ${problems.map((problem) => problem.message).join(' ')}`,
      { details: { problems } },
    );
  }
  return {
    name,
    isDevelopment,
    migrateOnStart: migrate === undefined ? isDevelopment : migrate === 'true',
  };
}
