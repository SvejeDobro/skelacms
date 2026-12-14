import { envelop, type Plugin, useEngine, useSchema } from '@envelop/core';
import { blockFieldSuggestionsPlugin } from '@escape.tech/graphql-armor-block-field-suggestions';
import { costLimitPlugin } from '@escape.tech/graphql-armor-cost-limit';
import { maxAliasesPlugin } from '@escape.tech/graphql-armor-max-aliases';
import { maxDepthPlugin } from '@escape.tech/graphql-armor-max-depth';
import { maxDirectivesPlugin } from '@escape.tech/graphql-armor-max-directives';
import { maxTokensPlugin } from '@escape.tech/graphql-armor-max-tokens';
import {
  type ASTVisitor,
  type DocumentNode,
  execute,
  type ExecutionResult,
  GraphQLError,
  type GraphQLSchema,
  parse,
  specifiedRules,
  subscribe,
  validate,
  type ValidationContext,
} from 'graphql';

// Parsing, validation and execution of an operation (plan repository, ADR
// 0126): graphql-js through envelop, with the limits of ADR 0122. Nothing
// here knows HTTP.

/** The limits of an operation (ADR 0122). The same for both schemas. */
export const GRAPHQL_LIMITS = {
  /** Tokens of a document. Checked while it is parsed. */
  tokens: 1000,
  depth: 8,
  /**
   * Of an introspection query, which `depth` leaves out, counted with its
   * fragments written out. The query tools send (`getIntrospectionQuery` of
   * graphql-js 16) is 15 deep counted so; a later one may nest types a
   * little deeper. graphql-js itself refuses lists of an introspection
   * nested three times; this bounds the rest.
   */
  introspectionDepth: 20,
  aliases: 10,
  directives: 10,
  /** With the default weights of the plugin. */
  cost: 1000,
} as const;

export type GraphqlLimit = keyof typeof GRAPHQL_LIMITS;

/**
 * An operation over a limit. Each plugin is told to hand its refusal to
 * us instead of answering in its own words and with its own status (ADR
 * 0117): this is what it is handed as.
 */
export class LimitExceeded extends Error {
  override readonly name = 'LimitExceeded';
  readonly limit: GraphqlLimit;

  constructor(limit: GraphqlLimit) {
    super(`The operation is over the limit "${limit}".`);
    this.limit = limit;
  }
}

const refusedAs = (limit: GraphqlLimit) => ({
  propagateOnRejection: false,
  onReject: [
    (): never => {
      throw new LimitExceeded(limit);
    },
  ],
});

/** The name, for the log and for a client, of the rule of ours an error came from. */
export const RULE_OF_AN_ERROR = 'rule';

/**
 * A kind of operation the schema has no root type for: a mutation sent to
 * the delivery schema, a subscription sent to either. graphql-js finds
 * that out only when it starts to execute, and answers as if the operation
 * had run; ADR 0124 wants a request that cannot run refused before.
 */
export function OperationsOfTheSchemaRule(context: ValidationContext): ASTVisitor {
  return {
    OperationDefinition(node) {
      const root = context.getSchema().getRootType(node.operation);
      if (root !== undefined && root !== null) return;
      context.reportError(
        new GraphQLError(`This API takes no ${node.operation}.`, {
          nodes: node,
          extensions: { [RULE_OF_AN_ERROR]: 'operationType' },
        }),
      );
    },
  };
}

const ourRules: Plugin = {
  onValidate({ addValidationRule }) {
    addValidationRule(OperationsOfTheSchemaRule);
  },
};

/** What one request needs of the engine. Typed here once: envelop gives these as functions of any shape. */
export interface Engine {
  /** @throws GraphQLError for a document that does not parse; LimitExceeded for one with too many tokens */
  readonly parse: (source: string) => DocumentNode;
  /** @throws LimitExceeded for an operation over a limit */
  readonly validate: (document: DocumentNode) => readonly GraphQLError[];
  readonly run: (operation: {
    readonly document: DocumentNode;
    readonly variables: Readonly<Record<string, unknown>> | undefined;
    readonly operationName: string | undefined;
    readonly context: unknown;
  }) => Promise<ExecutionResult>;
}

/**
 * The engine of one schema, as a function that gives the engine of one
 * request: a plugin may keep what it learned while parsing for the
 * validation, so two requests never share the three functions.
 */
export function createEngine(schema: GraphQLSchema): () => Engine {
  const getEnveloped = envelop({
    plugins: [
      useEngine({ parse, validate, execute, subscribe, specifiedRules }),
      useSchema(schema),
      maxTokensPlugin({ n: GRAPHQL_LIMITS.tokens, ...refusedAs('tokens') }),
      // The plugin, as it comes, does not count an alias of `__typename`. Ours has no exception.
      maxAliasesPlugin({ n: GRAPHQL_LIMITS.aliases, allowList: [], ...refusedAs('aliases') }),
      // Depth and cost leave an introspection query out, as the plugins come: the
      // query tools send is deeper than any of ours (ADR 0123).
      maxDepthPlugin({ n: GRAPHQL_LIMITS.depth, ...refusedAs('depth') }),
      // So introspection has a depth of its own (ADR 0126). This one counts
      // every operation; one that is not introspection was refused above.
      maxDepthPlugin({
        n: GRAPHQL_LIMITS.introspectionDepth,
        ignoreIntrospection: false,
        flattenFragments: true,
        ...refusedAs('introspectionDepth'),
      }),
      maxDirectivesPlugin({ n: GRAPHQL_LIMITS.directives, ...refusedAs('directives') }),
      costLimitPlugin({ maxCost: GRAPHQL_LIMITS.cost, ...refusedAs('cost') }),
      // No "did you mean": a message names only what the client wrote.
      blockFieldSuggestionsPlugin({ mask: '' }),
      ourRules,
    ],
  });
  return () => {
    const enveloped = getEnveloped({}) as {
      parse: typeof parse;
      validate: typeof validate;
      execute: typeof execute;
      schema: GraphQLSchema;
    };
    return {
      parse: (source) => enveloped.parse(source),
      validate: (document) => enveloped.validate(enveloped.schema, document),
      run: async ({ document, variables, operationName, context }) =>
        enveloped.execute({
          schema: enveloped.schema,
          document,
          variableValues: variables,
          operationName,
          contextValue: context,
        }),
    };
  };
}
