import type { ProjectDescription } from '@skelacms/core';

import type { NotFound, Outcome, OutcomeCode } from './outcome.ts';
import {
  type AdminDocument,
  type AdminList,
  readDescription,
  readDocument,
  readFailure,
  readList,
} from './read-response.ts';
import { SdkError } from './sdk-error.ts';

/**
 * The client of the admin API, over REST (plan repository, ADR 0134).
 *
 * **Unstable until v0.1:** everything here may change in any release.
 *
 * It holds no state: a base URL and a `fetch`. It uses nothing of Node and
 * nothing of a browser but `fetch`, `URL` and `AbortSignal`.
 */

export interface AdminClientOptions {
  /** The origin of the server: `https://cms.example.com`. In a browser, the origin of the page. */
  readonly baseUrl: string;
  /** The `fetch` to use. The global one when absent. */
  readonly fetch?: typeof fetch;
}

/** What every call takes besides its own arguments. */
export interface CallOptions {
  /** The content locale. The default locale of the project when absent. */
  readonly locale?: string;
  readonly signal?: AbortSignal;
}

export interface ReadOptions extends CallOptions {
  /** Whether an empty localized field is filled from the default locale. */
  readonly fallback?: boolean;
}

export interface ListQuery extends ReadOptions {
  /** A filter, as the API takes it: `{ status: { in: ['idea'] } }`. The server judges it. */
  readonly filter?: unknown;
  readonly sort?: readonly { readonly field: string; readonly direction: 'asc' | 'desc' }[];
  readonly limit?: number;
  /** The `nextCursor` of the page before. */
  readonly after?: string;
}

/** The document a save or a publish is based on. The version is not optional (ADR 0021). */
export interface DocumentVersion {
  readonly id: string;
  readonly version: number;
}

/** The values of a write, by field. `null` clears a field; a field that is absent is left as it is. */
export type WriteValues = Readonly<Record<string, unknown>>;

export interface AdminClient {
  /** What the collections of the project are, for the screens of the admin (ADR 0128). */
  readonly collections: (options?: {
    readonly signal?: AbortSignal;
  }) => Promise<ProjectDescription>;
  readonly list: (
    collection: string,
    query?: ListQuery,
  ) => Promise<Outcome<AdminList, 'VALIDATION_FAILED' | 'NOT_FOUND'>>;
  readonly read: (
    collection: string,
    id: string,
    options?: ReadOptions,
  ) => Promise<Outcome<AdminDocument, 'VALIDATION_FAILED' | 'NOT_FOUND'>>;
  readonly create: (
    collection: string,
    values: WriteValues,
    options?: CallOptions,
  ) => Promise<Outcome<AdminDocument, 'VALIDATION_FAILED' | 'NOT_FOUND' | 'UNIQUE_VIOLATION'>>;
  readonly update: (
    collection: string,
    target: DocumentVersion,
    values: WriteValues,
    options?: CallOptions,
  ) => Promise<Outcome<AdminDocument, OutcomeCode>>;
  readonly publish: (
    collection: string,
    target: DocumentVersion,
    options?: CallOptions,
  ) => Promise<Outcome<AdminDocument, OutcomeCode>>;
  /** Takes away whatever is published. It names no version (ADR 0085). */
  readonly unpublish: (
    collection: string,
    id: string,
    options?: CallOptions,
  ) => Promise<Outcome<AdminDocument, 'VALIDATION_FAILED' | 'NOT_FOUND'>>;
}

const PREFIX = '/admin/api';

/**
 * A name or an id as one segment of a path. Anything else is not sent:
 * `..` would address another path of the server, and no encoding prevents
 * that, because a URL treats `%2e%2e` as `..` too.
 */
const SEGMENT = /^[A-Za-z0-9_-]{1,100}$/;

const NOT_FOUND: NotFound = { ok: false, code: 'NOT_FOUND' };

/** The codes that say: nothing was done, send it again (ADR 0096, 0099, 0102). */
const TRY_AGAIN: readonly string[] = [
  'DB_TRANSACTION_ABORTED',
  'DB_POOL_TIMEOUT',
  'DB_QUERY_CANCELLED',
  'RATE_LIMITED',
];

interface Request {
  readonly method: 'GET' | 'POST' | 'PATCH';
  /** The segments after the prefix. Each one is checked. */
  readonly segments: readonly string[];
  readonly parameters?: Readonly<Record<string, string | undefined>>;
  /** Sent as JSON when present. */
  readonly body?: unknown;
  readonly version?: number;
  readonly signal?: AbortSignal | undefined;
}

interface Answer {
  readonly status: number;
  readonly ok: boolean;
  readonly body: unknown;
  readonly retryAfter: number | undefined;
}

function secondsOf(header: string | null): number | undefined {
  if (header === null || !/^\d{1,6}$/.test(header)) return undefined;
  return Number(header);
}

export function createAdminClient(options: AdminClientOptions): AdminClient {
  // Read when a call is made, so that a test or a page may replace the global one.
  const send = (input: URL, init: RequestInit): Promise<Response> =>
    (options.fetch ?? globalThis.fetch)(input, init);
  // Throws for a base that is no URL when the client is made, not at the first call.
  const base = new URL(options.baseUrl);

  /** Sends a request. Resolves to `undefined` when a segment is nothing the server could have. */
  async function call(request: Request): Promise<Answer | undefined> {
    if (!request.segments.every((segment) => SEGMENT.test(segment))) return undefined;
    const url = new URL(`${PREFIX}/${request.segments.join('/')}`, base);
    for (const [name, value] of Object.entries(request.parameters ?? {})) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    const headers: Record<string, string> = { accept: 'application/json' };
    if (request.body !== undefined) headers['content-type'] = 'application/json';
    if (request.version !== undefined) headers['if-match'] = `"${String(request.version)}"`;

    let response: Response;
    let text: string;
    try {
      response = await send(url, {
        method: request.method,
        headers,
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        // The admin and its API share an origin (ADR 0101); nothing is sent to another.
        credentials: 'same-origin',
        redirect: 'error',
      });
      text = await response.text();
    } catch (error) {
      // A call the caller stopped ends as the platform ends it.
      if (request.signal?.aborted === true) throw error;
      throw new SdkError('network');
    }

    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      throw new SdkError('notJson', { status: response.status });
    }
    return {
      status: response.status,
      ok: response.ok,
      body,
      retryAfter: secondsOf(response.headers.get('retry-after')),
    };
  }

  /** The members of a JSON object, or the error for a body that is none. */
  function membersOf(answer: Answer): Readonly<Record<string, unknown>> {
    if (typeof answer.body !== 'object' || answer.body === null || Array.isArray(answer.body)) {
      throw new SdkError('unexpectedShape', { status: answer.status });
    }
    return answer.body as Readonly<Record<string, unknown>>;
  }

  /**
   * The failure of a response that is no success: one of the outcomes the
   * call may end in, or an error.
   */
  function failureOf<Codes extends OutcomeCode>(
    answer: Answer,
    allowed: readonly Codes[],
  ): Outcome<never, Codes> {
    const { code, details, requestId } = membersOf(answer);
    const about = {
      status: answer.status,
      ...(typeof code === 'string' ? { code } : {}),
      ...(typeof requestId === 'string' ? { requestId } : {}),
      ...(answer.retryAfter === undefined ? {} : { retryAfter: answer.retryAfter }),
    };
    if (typeof code !== 'string') throw new SdkError('unexpectedShape', about);
    if (TRY_AGAIN.includes(code)) throw new SdkError('tryAgain', about);
    const failure = readFailure(code, details);
    if (failure === undefined) {
      // A code that is an outcome, with details this client does not know.
      throw new SdkError(answer.status >= 500 ? 'server' : 'unexpectedShape', about);
    }
    const expected = allowed.find((candidate) => candidate === failure.code);
    if (expected === undefined) throw new SdkError('server', about);
    return failure as Outcome<never, Codes>;
  }

  async function document<Codes extends OutcomeCode>(
    request: Request,
    allowed: readonly Codes[],
  ): Promise<Outcome<AdminDocument, Codes | 'NOT_FOUND'>> {
    const answer = await call(request);
    if (answer === undefined) return NOT_FOUND;
    if (!answer.ok) return failureOf(answer, [...allowed, 'NOT_FOUND']);
    const value = readDocument(membersOf(answer)['data']);
    if (value === undefined) throw new SdkError('unexpectedShape', { status: answer.status });
    return { ok: true, value };
  }

  const flag = (value: boolean | undefined): string | undefined =>
    value === undefined ? undefined : String(value);

  return {
    async collections({ signal } = {}) {
      const answer = await call({ method: 'GET', segments: ['collections'], signal });
      // The one path of this client that always exists.
      if (answer === undefined) throw new SdkError('unexpectedShape');
      if (!answer.ok) {
        failureOf(answer, []);
        throw new SdkError('server', { status: answer.status });
      }
      const value = readDescription(membersOf(answer)['data']);
      if (value === undefined) throw new SdkError('unexpectedShape', { status: answer.status });
      return value;
    },

    // A list is asked for in a body: a cursor can be longer than a URL may be (ADR 0116).
    async list(collection, query = {}) {
      const { signal, ...body } = query;
      const answer = await call({
        method: 'POST',
        segments: [collection, 'search'],
        body,
        signal,
      });
      if (answer === undefined) return NOT_FOUND;
      if (!answer.ok) return failureOf(answer, ['VALIDATION_FAILED', 'NOT_FOUND']);
      const { data, nextCursor } = membersOf(answer);
      const value = readList(data, nextCursor);
      if (value === undefined) throw new SdkError('unexpectedShape', { status: answer.status });
      return { ok: true, value };
    },

    read: (collection, id, { locale, fallback, signal } = {}) =>
      document(
        {
          method: 'GET',
          segments: [collection, id],
          parameters: { locale, fallback: flag(fallback) },
          signal,
        },
        ['VALIDATION_FAILED'],
      ),

    create: (collection, values, { locale, signal } = {}) =>
      document(
        { method: 'POST', segments: [collection], parameters: { locale }, body: values, signal },
        ['VALIDATION_FAILED', 'UNIQUE_VIOLATION'],
      ),

    update: (collection, { id, version }, values, { locale, signal } = {}) =>
      document(
        {
          method: 'PATCH',
          segments: [collection, id],
          parameters: { locale },
          body: values,
          version,
          signal,
        },
        ['VALIDATION_FAILED', 'VERSION_CONFLICT', 'UNIQUE_VIOLATION'],
      ),

    publish: (collection, { id, version }, { locale, signal } = {}) =>
      document(
        {
          method: 'POST',
          segments: [collection, id, 'publish'],
          parameters: { locale },
          version,
          signal,
        },
        ['VALIDATION_FAILED', 'VERSION_CONFLICT', 'UNIQUE_VIOLATION'],
      ),

    unpublish: (collection, id, { locale, signal } = {}) =>
      document(
        {
          method: 'POST',
          segments: [collection, id, 'unpublish'],
          parameters: { locale },
          signal,
        },
        ['VALIDATION_FAILED'],
      ),
  };
}
