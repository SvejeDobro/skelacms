import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';

/** What the server runs as (plan repository, ADR 0094). */
export type EnvironmentName = 'development' | 'test' | 'production';

const NAMES: readonly EnvironmentName[] = ['development', 'test', 'production'];

/** The variable that says what the server runs as. `NODE_ENV` is never read. */
export const ENV_VARIABLE = 'SKELACMS_ENV';
/** The variable that says whether the server applies pending migrations when it starts (ADR 0047). */
export const MIGRATE_ON_START_VARIABLE = 'SKELACMS_MIGRATE_ON_START';
/** The address the server listens on (ADR 0095). */
export const HOST_VARIABLE = 'SKELACMS_HOST';
/** The port the server listens on (ADR 0095). */
export const PORT_VARIABLE = 'SKELACMS_PORT';
/** The setting that accepts an admin API without a login on the network, in development (ADR 0095). The name is the warning. */
export const ADMIN_ON_NETWORK_VARIABLE = 'SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK';
/** How much the server logs (ADR 0103). */
export const LOG_LEVEL_VARIABLE = 'SKELACMS_LOG_LEVEL';

/** A level adds lines and never members: what a line may hold is the same at every level (ADR 0103). */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const LOG_LEVELS: readonly LogLevel[] = ['error', 'warn', 'info', 'debug'];

/** Where the server listens when the environment says nothing: this machine only. */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3000;

/**
 * The hosts that only this machine reaches (ADR 0095). The list is closed
 * and read as text: `127.0.0.2` and `0.0.0.0` are not on it.
 */
const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', '::1', 'localhost'];

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
/** Loose on purpose: the operating system is what refuses an address that does not exist. No zone, no brackets. */
const IPV6 = /^(?=(?:.*:){2})[0-9a-fA-F:.]{2,45}$/;
const PORT = /^[1-9]\d{0,4}$/;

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
  /** The address the server listens on: an IP address or `localhost`. `127.0.0.1` unless the environment says otherwise, in every environment. */
  readonly host: string;
  readonly port: number;
  /**
   * True when the server runs as development on a host that is no loopback
   * address and the unsafe setting accepted that: the admin API, which has
   * no login, is then open to the network. Said at every start.
   */
  readonly adminWithoutLoginOnNetwork: boolean;
  readonly logLevel: LogLevel;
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

  const givenHost = variables[HOST_VARIABLE];
  const host = givenHost ?? DEFAULT_HOST;
  if (host !== 'localhost' && !IPV4.test(host) && !IPV6.test(host)) {
    problems.push({
      variable: HOST_VARIABLE,
      message: `${HOST_VARIABLE} is an IP address or "localhost". Without the variable the server listens on ${DEFAULT_HOST}, which only this machine reaches.`,
    });
  }

  const givenPort = variables[PORT_VARIABLE];
  const port =
    givenPort === undefined ? DEFAULT_PORT : PORT.test(givenPort) ? Number(givenPort) : 0;
  if (port < 1 || port > 65_535) {
    problems.push({
      variable: PORT_VARIABLE,
      message: `${PORT_VARIABLE} is a port from 1 to 65535, in digits. Without the variable the server listens on ${DEFAULT_PORT}.`,
    });
  }

  const onNetwork = variables[ADMIN_ON_NETWORK_VARIABLE];
  if (onNetwork !== undefined && onNetwork !== 'true' && onNetwork !== 'false') {
    problems.push({
      variable: ADMIN_ON_NETWORK_VARIABLE,
      message: `${ADMIN_ON_NETWORK_VARIABLE} is "true" or "false". Without the variable a development server listens on a loopback address only.`,
    });
  }
  // Until authentication exists the admin API answers without a login, in
  // development only. On any host but a loopback address that means "open
  // to everyone on the network": 0.0.0.0 in a container, WSL shown to the
  // LAN, a tunnel.
  const isOnNetwork = !LOOPBACK_HOSTS.includes(host);
  if (isDevelopment && isOnNetwork && onNetwork !== 'true') {
    problems.push({
      variable: HOST_VARIABLE,
      message: `In development the admin API has no login, so the server listens only on 127.0.0.1, ::1 or localhost, and ${HOST_VARIABLE} names another host. Whoever reaches that host could read and change every document. To accept that, set ${ADMIN_ON_NETWORK_VARIABLE}=true.`,
    });
  }

  const givenLevel = variables[LOG_LEVEL_VARIABLE];
  const logLevel =
    givenLevel === undefined ? 'info' : LOG_LEVELS.find((candidate) => candidate === givenLevel);
  if (logLevel === undefined) {
    problems.push({
      variable: LOG_LEVEL_VARIABLE,
      message: `${LOG_LEVEL_VARIABLE} is "error", "warn", "info" or "debug". Without the variable it is "info".`,
    });
  }

  if (name === undefined || logLevel === undefined || problems.length > 0) {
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
    host,
    port,
    adminWithoutLoginOnNetwork: isDevelopment && isOnNetwork,
    logLevel,
  };
}
