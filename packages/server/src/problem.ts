import { CmsError, ERROR_CODES } from '@skelacms/core';

// Errors as responses (plan repository, ADR 0099): the one place of the
// server that turns an error into a status and a body.
//
// A response carries a code from the table below and no other. Every other
// `CmsError`, and every error that is none, is INTERNAL with the id of the
// request and nothing more.

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** A failure as a response says it (RFC 9457, with three members of ours). */
export interface Problem {
  readonly status: number;
  readonly code: string;
  /** The details of the error, which hold no values (ADR 0061, 0070). Never present for INTERNAL. */
  readonly details?: Readonly<Record<string, unknown>>;
  /** Seconds. Every 503 and every 429 has it: a client knows that sending again makes sense, and when. */
  readonly retryAfter?: number;
}

interface Outcome {
  readonly status: number;
  readonly title: string;
  readonly retryAfter?: number;
}

/** What a client may see. The list is closed. */
const OUTCOMES: Readonly<Record<string, Outcome>> = {
  [ERROR_CODES.VALIDATION_FAILED]: { status: 400, title: 'The request was not accepted.' },
  [ERROR_CODES.NOT_FOUND]: { status: 404, title: 'There is no such thing here.' },
  [ERROR_CODES.VERSION_CONFLICT]: {
    status: 412,
    title: 'The document was changed since it was read.',
  },
  [ERROR_CODES.UNIQUE_VIOLATION]: {
    status: 409,
    title: 'Another document holds that value.',
  },
  // Nothing was changed: send it again.
  [ERROR_CODES.DB_TRANSACTION_ABORTED]: {
    status: 503,
    title: 'The request was not carried out. Send it again.',
    retryAfter: 1,
  },
  [ERROR_CODES.DB_POOL_TIMEOUT]: {
    status: 503,
    title: 'The server is busy. Send the request again.',
    retryAfter: 1,
  },
  // Too busy or too heavy: later, not at once.
  [ERROR_CODES.DB_QUERY_CANCELLED]: {
    status: 503,
    title: 'The request took too long and was stopped.',
    retryAfter: 10,
  },
  // When to come back is in Retry-After, counted for each refusal (ADR 0102, 0114).
  [ERROR_CODES.RATE_LIMITED]: { status: 429, title: 'Too many requests. Send it again later.' },
  [ERROR_CODES.INTERNAL]: { status: 500, title: 'Something failed on the server.' },
};

export const INTERNAL: Problem = { status: 500, code: ERROR_CODES.INTERNAL };

/** An unknown path, and everything that is answered like one. The body tells nothing about why. */
export const NOT_FOUND: Problem = { status: 404, code: ERROR_CODES.NOT_FOUND };

/**
 * A request the HTTP layer refuses before any rule of the core sees it.
 * The code is VALIDATION_FAILED and the path names the part, as the
 * problems of a query do; nothing the client sent is repeated.
 */
export function refusedRequest(
  status: 400 | 403 | 406 | 408 | 413 | 415 | 428 | 431,
  path: string,
  rule: string,
  message: string,
): Problem {
  return {
    status,
    code: ERROR_CODES.VALIDATION_FAILED,
    details: { problems: [{ path, rule, message }] },
  };
}

/** The errors of the framework that are the fault of the request, by the framework's code. */
const FRAMEWORK: Readonly<Record<string, Problem>> = {
  FST_ERR_CTP_BODY_TOO_LARGE: refusedRequest(413, 'body', 'size', 'The body is too large.'),
  FST_ERR_CTP_INVALID_MEDIA_TYPE: refusedRequest(
    415,
    'headers.content-type',
    'contentType',
    'A body is accepted as application/json only.',
  ),
  FST_ERR_CTP_EMPTY_JSON_BODY: refusedRequest(400, 'body', 'json', 'The body is empty.'),
  FST_ERR_CTP_INVALID_JSON_BODY: refusedRequest(400, 'body', 'json', 'The body is not JSON.'),
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: refusedRequest(
    400,
    'headers.content-length',
    'size',
    'The body is not as long as Content-Length says.',
  ),
  FST_ERR_NOT_FOUND: NOT_FOUND,
  FST_ERR_BAD_URL: NOT_FOUND,
  FST_ERR_MAX_PARAM_LENGTH: NOT_FOUND,
};

const OTHER_REFUSAL = refusedRequest(400, 'request', 'http', 'The request cannot be read.');

/**
 * The problem an error is answered with.
 *
 * A `CmsError` whose code is an outcome keeps its code and its details.
 * An error of the framework that blames the request becomes
 * VALIDATION_FAILED or NOT_FOUND. Everything else is INTERNAL: neither the
 * message of an error nor its cause ever reaches a client (ADR 0048).
 */
/**
 * An error for a request the HTTP layer refuses, with its problem. Made by
 * `refuse` only, which the server also hands to the API packages (ADR
 * 0110): they cannot choose a code, and no status outside the list.
 */
class RequestRefusedError extends Error {
  override readonly name = 'RequestRefusedError';
  readonly problem: Problem;

  constructor(problem: Problem) {
    super('The request was refused.');
    this.problem = problem;
  }
}

/**
 * The error for a request over the rate limit (ADR 0102): `429` with
 * `RATE_LIMITED`, no details, and the seconds until the window of that
 * client ends.
 */
export function rateLimited(retryAfterSeconds: number): Error {
  return new RequestRefusedError({
    status: 429,
    code: ERROR_CODES.RATE_LIMITED,
    retryAfter: Math.max(1, Math.ceil(retryAfterSeconds)),
  });
}

/** The error that `problemOf` answers as a refusal of the request, with `VALIDATION_FAILED`. */
export function refuse(...parts: Parameters<typeof refusedRequest>): Error {
  return new RequestRefusedError(refusedRequest(...parts));
}

export function problemOf(error: unknown): Problem {
  if (error instanceof RequestRefusedError) return error.problem;
  if (error instanceof CmsError) {
    const outcome = OUTCOMES[error.code];
    // RATE_LIMITED is the server's own answer, made by `rateLimited` with
    // its Retry-After. As the code of an error from anywhere else it is no outcome.
    if (
      outcome === undefined ||
      error.code === ERROR_CODES.INTERNAL ||
      error.code === ERROR_CODES.RATE_LIMITED
    ) {
      return INTERNAL;
    }
    return {
      status: outcome.status,
      code: error.code,
      ...(error.details === undefined ? {} : { details: error.details }),
      ...(outcome.retryAfter === undefined ? {} : { retryAfter: outcome.retryAfter }),
    };
  }
  if (typeof error !== 'object' || error === null) return INTERNAL;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  // An own key only: a code such as "constructor" names nothing on the table.
  const known = code !== undefined && Object.hasOwn(FRAMEWORK, code) ? FRAMEWORK[code] : undefined;
  if (known !== undefined) return known;
  // The parsers the framework uses mark what they refuse with a status of
  // their own: JSON with a "__proto__" key, for one.
  const status = 'statusCode' in error ? error.statusCode : undefined;
  if (typeof status === 'number' && status >= 400 && status < 500) return OTHER_REFUSAL;
  return INTERNAL;
}

/**
 * What of an error a client of GraphQL sees (ADR 0110, 0124): the same
 * code, details and seconds as `problemOf` gives REST, without the status,
 * and the sentence of the code. Nothing of the error itself.
 */
export function outcomeOf(error: unknown): {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly retryAfter?: number;
} {
  const { code, details, retryAfter } = problemOf(error);
  return {
    code,
    message: OUTCOMES[code]?.title ?? 'Something failed on the server.',
    ...(details === undefined ? {} : { details }),
    ...(retryAfter === undefined ? {} : { retryAfter }),
  };
}

/** Whether an operator must see an error: what a client can do nothing about. */
export function isForTheOperator(error: unknown): boolean {
  return problemOf(error).status >= 500;
}

/** The body of a problem. `type` is "about:blank" until the documentation has an address; clients switch on `code`. */
export function problemBody(problem: Problem, requestId: string): string {
  return JSON.stringify({
    type: 'about:blank',
    title: OUTCOMES[problem.code]?.title ?? 'Something failed on the server.',
    status: problem.status,
    code: problem.code,
    ...(problem.details === undefined ? {} : { details: problem.details }),
    requestId,
  });
}

/**
 * The problem for a request that is no HTTP, or that did not arrive: Node
 * refuses it before the framework sees it (ADR 0101). By the code of
 * Node's error, never by its message.
 */
export function problemOfClientError(code: string | undefined): Problem {
  if (code === 'HPE_HEADER_OVERFLOW') {
    return refusedRequest(
      431,
      'headers',
      'size',
      'The request line and the headers are too large.',
    );
  }
  if (code === 'ERR_HTTP_REQUEST_TIMEOUT') {
    return refusedRequest(408, 'request', 'timeout', 'The request did not arrive in time.');
  }
  return OTHER_REFUSAL;
}
