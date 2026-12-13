import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import { SHORTEST_PREFIX, trustedProxiesOf } from './trusted-proxies.ts';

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
/** The hosts the admin API answers to when a development server is on the network (ADR 0111). */
export const ALLOWED_HOSTS_VARIABLE = 'SKELACMS_ALLOWED_HOSTS';
/** How many requests a minute one client address may send to the delivery API (ADR 0102). */
export const DELIVERY_RATE_LIMIT_VARIABLE = 'SKELACMS_DELIVERY_RATE_LIMIT';
/** The proxies whose forwarding header says where a request came from (ADR 0102, 0113). */
export const TRUSTED_PROXIES_VARIABLE = 'SKELACMS_TRUSTED_PROXIES';
/** How much the server logs (ADR 0103). */
export const LOG_LEVEL_VARIABLE = 'SKELACMS_LOG_LEVEL';

/** A level adds lines and never members: what a line may hold is the same at every level (ADR 0103). */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const LOG_LEVELS: readonly LogLevel[] = ['error', 'warn', 'info', 'debug'];

/** Where the server listens when the environment says nothing: this machine only. */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3000;
export const DEFAULT_DELIVERY_RATE_LIMIT = 600;
/** A positive whole number in digits, of at most seven: there is no value that means "no limit". */
const RATE_LIMIT = /^[1-9]\d{0,6}$/;

/**
 * The hosts that only this machine reaches (ADR 0095). The list is closed
 * and read as text: `127.0.0.2` and `0.0.0.0` are not on it.
 */
const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', '::1', 'localhost'];

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
/** Loose on purpose: the operating system is what refuses an address that does not exist. No zone, no brackets. */
const IPV6 = /^(?=(?:.*:){2})[0-9a-fA-F:.]{2,45}$/;
const PORT = /^[1-9]\d{0,4}$/;
/** A host as a `Host` header names it, without its port: a name or an IPv4 address in lower case, or an IPv6 address in brackets. */
const ALLOWED_HOST =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]{2,45}\])$/;
/** More names than any development server answers to. */
const MAX_ALLOWED_HOSTS = 20;

/**
 * The entries of `SKELACMS_ALLOWED_HOSTS`, in lower case, or `undefined`
 * when the value is not a list of hosts: an entry with a scheme, a port, a
 * path or a `*`, an empty entry, or too many.
 */
function allowedHostsOf(value: string): readonly string[] | undefined {
  const entries = value.split(',').map((entry) => entry.trim().toLowerCase());
  if (entries.length > MAX_ALLOWED_HOSTS) return undefined;
  return entries.every((entry) => ALLOWED_HOST.test(entry)) ? [...new Set(entries)] : undefined;
}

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
  /**
   * The hosts, besides the loopback names, that the `Host` header of a
   * request to the admin API may name (ADR 0111). Empty unless the unsafe
   * setting is on, which requires the list.
   */
  readonly allowedHosts: readonly string[];
  /** Requests a minute for one client address on the delivery API. Always a limit: it cannot be switched off (ADR 0102). */
  readonly deliveryRateLimit: number;
  /**
   * The proxies, as `address/length`, whose forwarding header is read
   * (ADR 0102, 0113). Empty by default: then the address of a client is
   * the address of the connection, whatever a header says.
   */
  readonly trustedProxies: readonly string[];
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

  // A development server on the network keeps the check of the Host header
  // (ADR 0111): it names the hosts it answers to, or it does not start.
  const givenHosts = variables[ALLOWED_HOSTS_VARIABLE];
  const opened = isDevelopment && onNetwork === 'true';
  let allowedHosts: readonly string[] = [];
  if (opened) {
    const hosts = givenHosts === undefined ? undefined : allowedHostsOf(givenHosts);
    if (hosts === undefined) {
      problems.push({
        variable: ALLOWED_HOSTS_VARIABLE,
        message: `With ${ADMIN_ON_NETWORK_VARIABLE} the admin API answers only to the hosts that ${ALLOWED_HOSTS_VARIABLE} names, and it ${givenHosts === undefined ? 'is not set' : 'is not a list of hosts'}. Write the names or addresses a browser reaches this server by, separated by commas, without a scheme, a port or a path: ${ALLOWED_HOSTS_VARIABLE}=cms.dev.internal,192.168.1.20. An IPv6 address goes in brackets. A page on any site could otherwise reach the admin API through a name that resolves to this server.`,
      });
    } else {
      allowedHosts = hosts;
    }
  } else if (givenHosts !== undefined && onNetwork !== 'true') {
    problems.push({
      variable: ALLOWED_HOSTS_VARIABLE,
      message: `${ALLOWED_HOSTS_VARIABLE} is read only by a development server with ${ADMIN_ON_NETWORK_VARIABLE}=true. It restricts nothing by itself; remove it.`,
    });
  }

  const givenLimit = variables[DELIVERY_RATE_LIMIT_VARIABLE];
  const deliveryRateLimit =
    givenLimit === undefined
      ? DEFAULT_DELIVERY_RATE_LIMIT
      : RATE_LIMIT.test(givenLimit)
        ? Number(givenLimit)
        : undefined;
  if (deliveryRateLimit === undefined) {
    problems.push({
      variable: DELIVERY_RATE_LIMIT_VARIABLE,
      message: `${DELIVERY_RATE_LIMIT_VARIABLE} is how many requests a minute one client address may send to the delivery API: a whole number from 1 to 9999999, in digits. The limit cannot be switched off. Without the variable it is ${String(DEFAULT_DELIVERY_RATE_LIMIT)}.`,
    });
  }

  const givenProxies = variables[TRUSTED_PROXIES_VARIABLE];
  const trustedProxies = givenProxies === undefined ? [] : trustedProxiesOf(givenProxies);
  if (trustedProxies === undefined) {
    problems.push({
      variable: TRUSTED_PROXIES_VARIABLE,
      message: `${TRUSTED_PROXIES_VARIABLE} names the reverse proxies in front of this server: addresses and ranges separated by commas, such as 10.0.0.0/8,fd00::/8. A range is at least /${String(SHORTEST_PREFIX.ipv4)} for IPv4, /${String(SHORTEST_PREFIX.ipv6UniqueLocal)} inside fc00::/7 and /${String(SHORTEST_PREFIX.ipv6)} for any other IPv6, and "trust every proxy" cannot be written: whoever connects from a named range decides which address the rate limit counts. Without the variable no forwarding header is read.`,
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

  if (
    name === undefined ||
    logLevel === undefined ||
    deliveryRateLimit === undefined ||
    trustedProxies === undefined ||
    problems.length > 0
  ) {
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
    allowedHosts,
    deliveryRateLimit,
    trustedProxies,
    logLevel,
  };
}
