import { ERROR_CODES } from '@skelacms/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { GraphQLError, type GraphQLFormattedError, type GraphQLSchema } from 'graphql';

import {
  createEngine,
  GRAPHQL_LIMITS,
  type GraphqlLimit,
  LimitExceededError,
  OUR_RULES,
  rowsOf,
  RULE_OF_AN_ERROR,
} from './engine.ts';

// GraphQL over HTTP, as ADR 0124 and 0126 of the plan repository have it:
// the media type, the reading of a request, the statuses and the shape of
// an error are all here, and are ours.
//
// Security-critical. What this file keeps:
// - a request is read strictly, and anything it does not name is refused;
// - nothing runs before the document passed the limits and the validation;
// - an error of the execution reaches a client only as the server decided
//   (ADR 0110): its code, its details, never its message or its cause;
// - the log is told a code and the name of a rule, and nothing a client
//   wrote: not the document, the variables or the name of the operation.

export const GRAPHQL_RESPONSE = 'application/graphql-response+json';
const JSON_RESPONSE = 'application/json';

/** What of an error leaves the process. Decided by the server (ADR 0110). */
export interface Outcome {
  readonly code: string;
  /** For people, fixed for the code. Never the message of the error. */
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  /** Seconds, when sending the request again makes sense. */
  readonly retryAfter?: number;
}

/** The error for a request that is answered as a problem of the server, not as a GraphQL response. */
export type Refuse = (status: 406, path: string, rule: string, message: string) => Error;

/** What the server hands over when it mounts a GraphQL path (ADR 0110). */
export interface GraphqlHttpOptions {
  readonly refuse: Refuse;
  readonly outcomeOf: (error: unknown) => Outcome;
  /** Puts the code, and the rule when there is one, on the line of the request in the log. */
  readonly noteOutcome: (reply: FastifyReply, code: string, rule?: string) => void;
  /** Tells the server of an error of the execution; the server decides whether an operator must see it. */
  readonly noteError: (request: FastifyRequest, error: unknown) => void;
}

export interface GraphqlPath extends GraphqlHttpOptions {
  readonly schema: GraphQLSchema;
  /** Whether the schema answers introspection (ADR 0123). */
  readonly introspection: boolean;
  /** The context the resolvers are given for a request. */
  readonly contextOf: (request: FastifyRequest) => unknown;
}

/** The rules a request can be refused by before it runs, as a client and the log name them. */
export type RequestRule =
  'request' | 'syntax' | 'document' | 'operation' | (typeof OUR_RULES)[number] | GraphqlLimit;

type Media = 'graphql' | 'json';

/**
 * The media type a client is answered in ("Body" of the GraphQL over HTTP
 * draft): the GraphQL one when it is accepted or nothing is said, JSON for
 * a client that accepts only that, and neither is no client of ours.
 */
export function mediaOf(accept: string | undefined): Media | undefined {
  if (accept === undefined || accept.trim() === '') return 'graphql';
  const accepted = accept
    .split(',')
    .map((range) => {
      const [type = '', ...parameters] = range.split(';').map((part) => part.trim().toLowerCase());
      const q = parameters.find((parameter) => parameter.startsWith('q='));
      return { type, refused: q !== undefined && Number(q.slice(2)) === 0 };
    })
    .filter((range) => !range.refused)
    .map((range) => range.type);
  if (accepted.includes(GRAPHQL_RESPONSE)) return 'graphql';
  if (accepted.some((type) => type === JSON_RESPONSE || type === 'application/*' || type === '*/*'))
    return 'json';
  return undefined;
}

export interface GraphqlRequest {
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>> | undefined;
  readonly operationName: string | undefined;
}

const REQUEST_KEYS: readonly string[] = ['query', 'variables', 'operationName'];

/**
 * A request, read strictly (ADR 0126). The result is the request, or the
 * sentence that says what is wrong with it; a sentence never repeats what
 * was sent.
 */
export function readRequest(body: unknown): GraphqlRequest | string {
  if (Array.isArray(body)) return 'A request holds one operation. A batch is not accepted.';
  if (typeof body !== 'object' || body === null) {
    return 'A request is an object with "query" and, when needed, "variables" and "operationName".';
  }
  const input = body as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(input)) {
    if (key === 'extensions') {
      return '"extensions" is not accepted: there are no persisted operations.';
    }
    if (!REQUEST_KEYS.includes(key)) {
      return 'A request has the keys "query", "variables" and "operationName", and no other.';
    }
  }
  const { query, variables, operationName } = input;
  if (typeof query !== 'string') return '"query" is the document, as a string.';
  if (
    variables !== undefined &&
    variables !== null &&
    (typeof variables !== 'object' || Array.isArray(variables))
  ) {
    return '"variables" is an object, or it is left out.';
  }
  if (operationName !== undefined && operationName !== null && typeof operationName !== 'string') {
    return '"operationName" is a string, or it is left out.';
  }
  return {
    query,
    // A null is how some clients say "none".
    variables:
      variables === undefined || variables === null
        ? undefined
        : (variables as Readonly<Record<string, unknown>>),
    operationName: operationName ?? undefined,
  };
}

const LIMIT_MESSAGES: Readonly<Record<GraphqlLimit, string>> = {
  tokens: 'The document is too large.',
  depth: 'The operation is nested too deeply.',
  introspectionDepth: 'The introspection query is nested too deeply.',
  aliases: 'The operation has too many aliases.',
  directives: 'The operation has too many directives.',
  cost: 'The operation asks for too much at once.',
  rows: 'The lists of the operation ask for too many documents at once.',
};

/** The part of an error of graphql-js that a refusal passes on: its words and where in the document. */
interface Refusal {
  readonly message: string;
  readonly locations?: GraphQLFormattedError['locations'];
  readonly rule: RequestRule;
}

function refusalOf(error: GraphQLError, rule: RequestRule): Refusal {
  const own: unknown = error.extensions[RULE_OF_AN_ERROR];
  return {
    // The plugin that hides suggestions leaves the space they followed.
    message: error.message.trim(),
    ...(error.locations === undefined ? {} : { locations: error.locations }),
    rule: OUR_RULES.find((ours) => ours === own) ?? rule,
  };
}

/**
 * Registers `POST /graphql` on the scope it is given. The scope has the
 * prefix of its API, so its body limit, its rate limit and its checks hold
 * here as on every other route (ADR 0118). No other method is registered.
 */
export function graphqlPath(path: GraphqlPath): (scope: FastifyInstance) => void {
  const engineOfARequest = createEngine(path.schema, { introspection: path.introspection });

  return (scope) => {
    scope.post('/graphql', async (request, reply) => {
      const media = mediaOf(request.headers.accept);
      if (media === undefined) {
        throw path.refuse(
          406,
          'headers.accept',
          'accept',
          `A GraphQL response is ${GRAPHQL_RESPONSE} or ${JSON_RESPONSE}.`,
        );
      }
      const send = (status: number, body: unknown): FastifyReply =>
        reply
          .code(status)
          // Only a success changes its media type for a legacy client ("Body").
          .type(
            `${media === 'json' && status >= 200 && status < 300 ? JSON_RESPONSE : GRAPHQL_RESPONSE}; charset=utf-8`,
          )
          .send(JSON.stringify(body));
      /** A request that did not run: errors, and no data. */
      const refused = (status: 400 | 422, refusals: readonly Refusal[]): FastifyReply => {
        path.noteOutcome(reply, ERROR_CODES.VALIDATION_FAILED, refusals[0]?.rule);
        return send(status, {
          errors: refusals.map(({ message, locations, rule }) => ({
            message,
            ...(locations === undefined ? {} : { locations }),
            extensions: { code: ERROR_CODES.VALIDATION_FAILED, rule, requestId: request.id },
          })),
        });
      };
      const overLimit = (limit: GraphqlLimit): FastifyReply =>
        // The document could not be taken at all when it has too many tokens.
        refused(limit === 'tokens' ? 400 : 422, [{ message: LIMIT_MESSAGES[limit], rule: limit }]);

      if (Object.keys(request.query as object).length > 0) {
        return refused(422, [
          { message: 'A request is in the body. The URL takes no parameter.', rule: 'request' },
        ]);
      }
      const read = readRequest(request.body);
      if (typeof read === 'string') return refused(422, [{ message: read, rule: 'request' }]);

      const engine = engineOfARequest();
      let document;
      try {
        document = engine.parse(read.query);
      } catch (error) {
        if (error instanceof LimitExceededError) return overLimit(error.limit);
        if (error instanceof GraphQLError) return refused(400, [refusalOf(error, 'syntax')]);
        throw error;
      }
      let invalid: readonly GraphQLError[];
      try {
        invalid = engine.validate(document);
      } catch (error) {
        if (error instanceof LimitExceededError) return overLimit(error.limit);
        throw error;
      }
      if (invalid.length > 0) {
        return refused(
          422,
          invalid.map((error) => refusalOf(error, 'document')),
        );
      }

      // Needs the variables, so it comes after the validation; still before anything runs (ADR 0127).
      const rows = rowsOf(path.schema, document, read.operationName, read.variables);
      if (rows !== undefined && rows > GRAPHQL_LIMITS.rows) return overLimit('rows');

      const result = await engine.run({
        document,
        variables: read.variables,
        operationName: read.operationName,
        context: path.contextOf(request),
      });
      if (result.data === undefined) {
        // No operation could be chosen, or the variables are not of their types: nothing ran.
        return refused(
          422,
          (result.errors ?? []).map((error) => refusalOf(error, 'operation')),
        );
      }

      const errors = (result.errors ?? []).map((error) => {
        // An error without an original is one of graphql-js about what a resolver returned.
        const thrown: unknown = error.originalError ?? error;
        path.noteError(request, thrown);
        const outcome = path.outcomeOf(thrown);
        return {
          message: outcome.message,
          ...(error.locations === undefined ? {} : { locations: error.locations }),
          ...(error.path === undefined ? {} : { path: error.path }),
          extensions: {
            code: outcome.code,
            ...(outcome.details === undefined ? {} : { details: outcome.details }),
            ...(outcome.retryAfter === undefined ? {} : { retryAfter: outcome.retryAfter }),
            requestId: request.id,
          },
        };
      });
      if (errors.length === 0) return send(200, { data: result.data });

      const [first] = errors;
      if (first !== undefined) path.noteOutcome(reply, first.extensions.code);
      const waits = errors.map((error) => error.extensions.retryAfter);
      // Nothing came back and every error says "again": the status says so too,
      // for a proxy or a monitor that reads no GraphQL (ADR 0124).
      if (result.data === null && waits.every((wait) => wait !== undefined)) {
        void reply.header('Retry-After', String(Math.max(...waits)));
        return send(503, { errors, data: null });
      }
      return send(200, { errors, data: result.data });
    });
  };
}
