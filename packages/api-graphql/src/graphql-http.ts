import { ERROR_CODES } from '@skelacms/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  type ASTNode,
  coerceInputValue,
  type DocumentNode,
  getLocation,
  GraphQLError,
  type GraphQLFormattedError,
  type GraphQLInputType,
  type GraphQLSchema,
  isInputObjectType,
  isInputType,
  isListType,
  isNonNullType,
  Kind,
  type OperationDefinitionNode,
  print,
  TypeInfo,
  typeFromAST,
  type VariableDefinitionNode,
  visit,
  visitWithTypeInfo,
} from 'graphql';

import {
  createEngine,
  GRAPHQL_LIMITS,
  type GraphqlLimit,
  LimitExceededError,
  OUR_RULES,
  rowsOf,
  RULE_OF_AN_ERROR,
} from './engine.ts';
import { JSON_LITERAL_FAULTS, jsonLiteralFaultOf } from './field-types/json.ts';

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
//   wrote: not the document, the variables or the name of the operation;
// - no error repeats a value a client sent: a variable, a value written in
//   the document, or the name of the operation. graphql-js quotes them in
//   its words, and a password in a variable of the wrong type would be
//   stored with the answer. Where its words can hold a value they are
//   replaced by ours, below, which name the variable or the argument and
//   the type that is expected. Names of the schema are no values and stay.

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

/** A refusal as a client is told it: words that hold no value it sent, and where in the document. */
interface Refusal {
  readonly message: string;
  readonly locations?: GraphQLFormattedError['locations'];
  readonly rule: RequestRule;
}

const located = (error: GraphQLError): Pick<Refusal, 'locations'> =>
  error.locations === undefined ? {} : { locations: error.locations };

/**
 * A document that does not parse. graphql-js says what it found, and what
 * it found can be a text or a number of the document: only the place is
 * passed on.
 */
function syntaxRefusal(error: GraphQLError): Refusal {
  return {
    message: 'The document is not GraphQL: it cannot be read from the place given.',
    ...located(error),
    rule: 'syntax',
  };
}

/** The kinds of node that are a value written in a document. */
const WRITTEN_VALUES: ReadonlySet<string> = new Set([
  Kind.INT,
  Kind.FLOAT,
  Kind.STRING,
  Kind.BOOLEAN,
  Kind.NULL,
  Kind.ENUM,
  Kind.LIST,
  Kind.OBJECT,
  Kind.OBJECT_FIELD,
]);

/**
 * The refusals of a document that does not pass the validation. An error
 * about a value written in the document is told in our words, with the
 * argument and the type its place takes, which one walk of the document
 * finds; every other error of graphql-js speaks of names only and is
 * passed on.
 */
function documentRefusals(
  schema: GraphQLSchema,
  document: DocumentNode,
  errors: readonly GraphQLError[],
): Refusal[] {
  const about = (error: GraphQLError): ASTNode | undefined => {
    const node = error.nodes?.[0];
    return node !== undefined && WRITTEN_VALUES.has(node.kind) ? node : undefined;
  };
  const values = new Set(errors.flatMap((error) => about(error) ?? []));
  const places = new Map<ASTNode, { type: string | undefined; argument: string | undefined }>();
  if (values.size > 0) {
    const info = new TypeInfo(schema);
    visit(
      document,
      visitWithTypeInfo(info, {
        enter(node) {
          if (!values.has(node)) return;
          // A field of an input object is judged by the object it is in.
          const type =
            node.kind === Kind.OBJECT_FIELD ? info.getParentInputType() : info.getInputType();
          places.set(node, {
            type: type === undefined || type === null ? undefined : String(type),
            argument: info.getArgument()?.name,
          });
        },
      }),
    );
  }
  return errors.map((error) => {
    const own: unknown = error.extensions[RULE_OF_AN_ERROR];
    const rule = OUR_RULES.find((ours) => ours === own) ?? 'document';
    const value = about(error);
    if (value === undefined) {
      // The plugin that hides suggestions leaves the space they followed.
      return { message: error.message.trim(), ...located(error), rule };
    }
    const place = places.get(value);
    const where = place?.argument === undefined ? '' : ` for the argument "${place.argument}"`;
    const expected =
      place?.type === undefined ? 'the type its place takes' : `the type "${place.type}"`;
    // A refusal of the scalar JSON says why, in one of its fixed sentences
    // (ADR 0176); its own message is not passed on either.
    const fault = jsonLiteralFaultOf(error);
    if (fault !== undefined) {
      return {
        message: `A value written in the document${where} is not a value of ${expected}: ${JSON_LITERAL_FAULTS[fault]}.`,
        ...located(error),
        rule,
      };
    }
    return {
      message:
        value.kind === Kind.OBJECT_FIELD
          ? `An input object written in the document${where} has a field that ${expected} does not have.`
          : `A value written in the document${where} is not a value of ${expected}.`,
      ...located(error),
      rule,
    };
  });
}

/** The type a path of a variable leads to: a number steps into a list, a name into an input object. */
function typeAt(
  type: GraphQLInputType,
  path: readonly (string | number)[],
): GraphQLInputType | undefined {
  let at: GraphQLInputType = type;
  for (const step of path) {
    const inner: GraphQLInputType = isNonNullType(at) ? at.ofType : at;
    if (typeof step === 'number') {
      if (!isListType(inner)) return undefined;
      at = inner.ofType;
    } else {
      if (!isInputObjectType(inner)) return undefined;
      const field = inner.getFields()[step];
      if (field === undefined) return undefined;
      at = field.type;
    }
  }
  return at;
}

/**
 * What is wrong with the value of one variable, in our words. graphql-js
 * found it first and quotes the value; the same check is asked again for
 * the places alone. A place is made of names of the schema and of
 * positions in a list, never of a key a client wrote.
 */
function variableRefusals(
  schema: GraphQLSchema,
  definition: VariableDefinitionNode,
  variables: Readonly<Record<string, unknown>> | undefined,
): Refusal[] {
  const type = typeFromAST(schema, definition.type);
  // A variable of no input type did not pass the validation.
  if (type === undefined || !isInputType(type)) return [];
  const name = definition.variable.name.value;
  const written = print(definition.type);
  const refusal = (message: string): Refusal => ({
    message,
    ...(definition.loc === undefined
      ? {}
      : { locations: [getLocation(definition.loc.source, definition.loc.start)] }),
    rule: 'operation',
  });
  if (variables === undefined || !Object.hasOwn(variables, name)) {
    return definition.defaultValue === undefined && isNonNullType(type)
      ? [refusal(`The variable "$${name}" of the type "${written}" was not given.`)]
      : [];
  }
  const messages = new Set<string>();
  coerceInputValue(variables[name], type, (path) => {
    const expected = path.length === 0 ? undefined : typeAt(type, path);
    messages.add(
      path.length === 0
        ? `The variable "$${name}" is not a value of the type "${written}".`
        : `The variable "$${name}" is not a value of the type "${written}": see "${[name, ...path].join('.')}"${expected === undefined ? '' : `, of the type "${String(expected)}"`}.`,
    );
  });
  return [...messages].map(refusal);
}

/**
 * The refusals of a request whose operation could not be started: none
 * could be chosen, or a variable is not of its type. Said in our words
 * throughout, since those of graphql-js quote the name of the operation
 * and the values of the variables.
 */
function operationRefusals(
  schema: GraphQLSchema,
  document: DocumentNode,
  request: GraphqlRequest,
): Refusal[] {
  const operations = document.definitions.filter(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === Kind.OPERATION_DEFINITION,
  );
  const said = (message: string): Refusal[] => [{ message, rule: 'operation' }];
  if (operations.length === 0) return said('The document has no operation.');
  let operation: OperationDefinitionNode | undefined;
  if (request.operationName === undefined) {
    if (operations.length > 1) {
      return said('The document has more than one operation: "operationName" says which one.');
    }
    [operation] = operations;
  } else {
    operation = operations.find((one) => one.name?.value === request.operationName);
    if (operation === undefined) {
      return said('The document has no operation of the name that "operationName" gives.');
    }
  }
  const refusals = (operation?.variableDefinitions ?? []).flatMap((definition) =>
    variableRefusals(schema, definition, request.variables),
  );
  return refusals.length > 0 ? refusals : said('The operation cannot be run as it was sent.');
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
        if (error instanceof GraphQLError) return refused(400, [syntaxRefusal(error)]);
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
        return refused(422, documentRefusals(path.schema, document, invalid));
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
        return refused(422, operationRefusals(path.schema, document, read));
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
