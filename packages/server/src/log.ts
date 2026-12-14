import { CmsError, type LogLevel } from '@skelacms/core';
import type { FastifyBaseLogger, FastifyServerOptions } from 'fastify';

// What the server logs (plan repository, ADR 0103).
//
// One JSON object per line. What a line may hold is the list below, and a
// member that is not on it does not exist: every line is rebuilt from the
// list before it is written, whoever asked for it. So a new header or a
// new property cannot reach the log by being forgotten on a list of things
// to hide, and no level adds a member.

/** What happened. A closed vocabulary; a line has no free text of its own. */
export type LogEvent =
  | 'request'
  | 'aborted'
  | 'rate-limited'
  | 'warning'
  | 'error'
  | 'startup-warning'
  | 'startup-step'
  | 'startup'
  | 'startup-refused'
  | 'listening'
  | 'shutdown'
  | 'stopped'
  | 'framework';

/** An error as a line may hold it. */
export type LoggedError =
  /** A `CmsError`: its message and details hold no values and no secrets (ADR 0048, 0061, 0070). */
  | { readonly code: string; readonly message: string; readonly details?: unknown }
  /** Any other error: three members, and its cause in the same three. No other property of it. */
  | {
      readonly name: string;
      readonly message: string;
      readonly stack?: string;
      readonly cause?: LoggedError;
    }
  /** An error the framework logged by itself: its text may quote a URL, so only where it came from is kept. */
  | {
      readonly name: string;
      readonly frameworkCode?: string;
      /** From the table below, never from the error. */
      readonly message?: string;
      readonly frames: string;
    };

/** Everything a line may hold. `time`, `level` and `requestId` are added by the logger. */
export interface LogLine {
  readonly event: LogEvent;
  readonly method?: string;
  /** The pattern of the route, never the URL. "unknown" for a path that is no route. */
  readonly route?: string;
  readonly status?: number;
  readonly durationMs?: number;
  readonly actor?: string;
  /** The code of a problem, of a warning or of a refusal. */
  readonly code?: string;
  /** The rule a GraphQL request was refused by: a word of ours, never one of the client (ADR 0124). */
  readonly rule?: string;
  readonly contentType?: string;
  readonly contentLength?: string;
  readonly userAgent?: string;
  /**
   * What a client was counted by, on a refusal by the rate limit and on no
   * other line (ADR 0103): an address is personal data.
   */
  readonly address?: string;
  readonly error?: LoggedError;
  readonly step?: string;
  readonly result?: string;
  /** The message of a warning of the startup. Never text a client wrote. */
  readonly message?: string;
  readonly environment?: string;
  readonly host?: string;
  readonly port?: number;
  readonly databases?: { readonly admin: string; readonly delivery: string };
}

const MEMBERS = [
  'event',
  'method',
  'route',
  'status',
  'durationMs',
  'actor',
  'code',
  'rule',
  'contentType',
  'contentLength',
  'userAgent',
  'address',
  'error',
  'step',
  'result',
  'message',
  'environment',
  'host',
  'port',
  'databases',
] as const satisfies readonly (keyof LogLine)[];

/** The options of the logger as Fastify takes them: its own and those of the logger underneath. */
type LoggerOptions = Exclude<NonNullable<FastifyServerOptions['logger']>, boolean>;

/** Where the lines go. The process gives its standard output; the server writes no file. */
export interface LogDestination {
  write(text: string): void;
}

/** A header a client wrote is cut to this length before it is logged. */
const MAX_HEADER_LENGTH = 200;
const MAX_CAUSES = 3;

/** The value of a header that may be logged, cut. A header given twice is not logged. */
export function loggedHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value.slice(0, MAX_HEADER_LENGTH) : undefined;
}

/** An error as the log holds it: by the kind of error, never by its own properties. */
export function loggedError(error: unknown, depth = 0): LoggedError {
  if (error instanceof CmsError) {
    return error.details === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, details: error.details };
  }
  if (!(error instanceof Error)) {
    return { name: 'NotAnError', message: 'A value that is no error was thrown.' };
  }
  return {
    name: error.name,
    message: error.message,
    ...(error.stack === undefined ? {} : { stack: error.stack }),
    ...(error.cause === undefined || depth >= MAX_CAUSES
      ? {}
      : { cause: loggedError(error.cause, depth + 1) }),
  };
}

/** The lines of a stack that say where, without the first ones, which repeat the message. */
function framesOf(error: Error): string {
  return (error.stack ?? '')
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .join('\n');
}

/**
 * What a code of the framework means, in words of ours. The message of
 * such an error is not logged, because it may quote the URL; a code on
 * this table is, so that a warning says what happened and not only that
 * something did. A code that is not here is logged by its name alone.
 */
const FRAMEWORK_MESSAGES: Readonly<Record<string, string>> = {
  FST_ERR_REP_ALREADY_SENT: 'A reply was sent twice for one request.',
  FST_ERR_REP_SENT_VALUE: 'A route marked its reply as sent and did not send it.',
  FST_ERR_REP_INVALID_PAYLOAD_TYPE: 'A route answered with a value that cannot be sent.',
  FST_ERR_SEND_INSIDE_ONERR: 'A reply was sent from inside a hook that runs after an error.',
  FST_ERR_SEND_UNDEFINED_ERR: 'An undefined value was thrown or sent as an error.',
  FST_ERR_FAILED_ERROR_SERIALIZATION: 'An error could not be written as a response.',
  FST_ERR_HOOK_TIMEOUT: 'A hook did not finish in time.',
  FST_ERR_PLUGIN_TIMEOUT: 'A plugin did not finish loading in time.',
};

/** The lines this module made. Anything else that reaches the logger came from the framework or a plugin. */
const OURS = new WeakSet<object>();

function rebuilt(line: LogLine): LogLine {
  const allowed: Record<string, unknown> = {};
  for (const member of MEMBERS) {
    if (line[member] !== undefined) allowed[member] = line[member];
  }
  // Checked member by member above: the list is the type.
  const result = allowed as unknown as LogLine;
  OURS.add(result);
  return result;
}

/** Writes one line. The only way the code of the server logs. */
export function writeLine(log: FastifyBaseLogger, level: LogLevel, line: LogLine): void {
  log[level](rebuilt(line));
}

const WARN = 40;

/**
 * What a call of the logger that did not come through `writeLine` is
 * turned into. The framework logs objects with a request or a reply in
 * them and messages that quote the URL; none of that is on the list. What
 * is kept is that it happened, and for an error its name, the framework's
 * code and where it was thrown. Below a warning and without an error
 * nothing is written.
 */
function frameworkLine(args: readonly unknown[], level: number): LogLine | undefined {
  const first = args[0];
  const error =
    first instanceof Error
      ? first
      : typeof first === 'object' && first !== null && 'err' in first && first.err instanceof Error
        ? first.err
        : undefined;
  if (error === undefined) return level < WARN ? undefined : rebuilt({ event: 'framework' });
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  // An own key only: a code such as "constructor" names nothing on the table.
  const message =
    code !== undefined && Object.hasOwn(FRAMEWORK_MESSAGES, code)
      ? FRAMEWORK_MESSAGES[code]
      : undefined;
  return rebuilt({
    event: 'framework',
    error: {
      name: error.name,
      ...(code?.startsWith('FST_') === true ? { frameworkCode: code } : {}),
      ...(message === undefined ? {} : { message }),
      frames: framesOf(error),
    },
  });
}

/**
 * The options of Fastify's logger (ADR 0103): JSON lines with the time in
 * UTC and the level as a word, nothing about the process, and the hook
 * that holds every line to the list.
 */
export function loggerOptions(level: LogLevel, out: LogDestination): LoggerOptions {
  return {
    level,
    stream: out,
    base: null,
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    formatters: { level: (label) => ({ level: label }) },
    hooks: {
      logMethod(args, method, numericLevel) {
        const first: unknown = args[0];
        const line =
          typeof first === 'object' && first !== null && OURS.has(first)
            ? first
            : frameworkLine(args, numericLevel);
        if (line !== undefined) method.call(this, line);
      },
    },
  };
}
