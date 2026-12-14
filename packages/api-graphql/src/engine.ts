import { envelop, type Plugin, useEngine, useSchema } from '@envelop/core';
import { blockFieldSuggestionsPlugin } from '@escape.tech/graphql-armor-block-field-suggestions';
import { costLimitPlugin } from '@escape.tech/graphql-armor-cost-limit';
import { maxAliasesPlugin } from '@escape.tech/graphql-armor-max-aliases';
import { maxDepthPlugin } from '@escape.tech/graphql-armor-max-depth';
import { maxDirectivesPlugin } from '@escape.tech/graphql-armor-max-directives';
import { maxTokensPlugin } from '@escape.tech/graphql-armor-max-tokens';
import { DEFAULT_LIMIT } from '@skelacms/core';
import {
  type ASTVisitor,
  type DocumentNode,
  execute,
  type ExecutionResult,
  type FragmentDefinitionNode,
  getArgumentValues,
  getDirectiveValues,
  getNamedType,
  getVariableValues,
  GraphQLError,
  GraphQLIncludeDirective,
  type GraphQLSchema,
  GraphQLSkipDirective,
  isIntrospectionType,
  Kind,
  type OperationDefinitionNode,
  OperationTypeNode,
  parse,
  type SelectionNode,
  type SelectionSetNode,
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
  /** The sum of the pages of the lists of an operation (ADR 0127). Counted by `rowsOf`, not by a plugin. */
  rows: 200,
} as const;

export type GraphqlLimit = keyof typeof GRAPHQL_LIMITS;

/**
 * An operation over a limit. Each plugin is told to hand its refusal to
 * us instead of answering in its own words and with its own status (ADR
 * 0117): this is what it is handed as.
 */
export class LimitExceededError extends Error {
  override readonly name = 'LimitExceededError';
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
      throw new LimitExceededError(limit);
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

/** What counts as a field of a mutation: everything but `__typename`, which changes nothing. */
function mutationFields(
  set: SelectionSetNode,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
  seen: Set<string>,
): number {
  let count = 0;
  for (const selection of set.selections) {
    if (selection.kind === Kind.FIELD) {
      if (selection.name.value !== '__typename') count += 1;
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      count += mutationFields(selection.selectionSet, fragments, seen);
    } else if (!seen.has(selection.name.value)) {
      seen.add(selection.name.value);
      const fragment = fragments.get(selection.name.value);
      if (fragment !== undefined) count += mutationFields(fragment.selectionSet, fragments, seen);
    }
  }
  return count;
}

/**
 * An operation has one mutation field (ADR 0121): each mutation is one
 * transaction of the data layer, and GraphQL would not undo the first
 * when the second fails. Counted as written: a field behind `@skip`
 * counts, so that what is refused does not depend on the variables.
 */
export function OneMutationRule(context: ValidationContext): ASTVisitor {
  return {
    OperationDefinition(node) {
      if (node.operation !== OperationTypeNode.MUTATION) return;
      const fragments = new Map(
        context
          .getDocument()
          .definitions.filter((definition) => definition.kind === Kind.FRAGMENT_DEFINITION)
          .map((fragment) => [fragment.name.value, fragment]),
      );
      if (mutationFields(node.selectionSet, fragments, new Set()) <= 1) return;
      context.reportError(
        new GraphQLError(
          'An operation has one mutation. Send the next one in a request of its own.',
          {
            nodes: node,
            extensions: { [RULE_OF_AN_ERROR]: 'oneMutation' },
          },
        ),
      );
    },
  };
}

/**
 * No introspection (ADR 0123), for the admin schema outside development.
 * What graphql-js's own rule for this refuses, under a rule and a sentence
 * of ours: a field of an introspection type, `__schema` and `__type`
 * among them. `__typename` is of no such type and works.
 */
export function NoIntrospectionRule(context: ValidationContext): ASTVisitor {
  let reported = false;
  return {
    Field(node) {
      const type = context.getType();
      if (reported || type === undefined || type === null) return;
      if (!isIntrospectionType(getNamedType(type))) return;
      reported = true;
      context.reportError(
        new GraphQLError('This API does not answer introspection.', {
          nodes: node,
          extensions: { [RULE_OF_AN_ERROR]: 'introspection' },
        }),
      );
    },
  };
}

/** The rules of ours an error can name in its extensions. */
export const OUR_RULES = ['operationType', 'oneMutation', 'introspection'] as const;

/** The mark, in the extensions of a field of a schema, of a field that returns a page of a list. */
export const PAGE_OF_A_LIST = 'skelacmsPageOfAList';

/** Whether a selection would run with these variables: `@skip` and `@include`, as the execution reads them. */
function runs(selection: SelectionNode, variables: Readonly<Record<string, unknown>>): boolean {
  if (getDirectiveValues(GraphQLSkipDirective, selection, variables)?.['if'] === true) return false;
  return getDirectiveValues(GraphQLIncludeDirective, selection, variables)?.['if'] !== false;
}

/**
 * The rows an operation asks for (ADR 0127): the sum of the pages of its
 * list fields, a list without a page counting as the default one of the
 * data layer. Needs the variables, so it is no validation rule; it is
 * called after the validation and before anything runs.
 *
 * `undefined` when the operation cannot be chosen or its variables or
 * arguments are not of their types: the execution refuses those, with the
 * words for it.
 *
 * Only the fields of the root are lists today. With the first relation a
 * list inside a list multiplies along its branch; the rule changes then.
 */
export function rowsOf(
  schema: GraphQLSchema,
  document: DocumentNode,
  operationName: string | undefined,
  variables: Readonly<Record<string, unknown>> | undefined,
): number | undefined {
  const operations = document.definitions.filter(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === Kind.OPERATION_DEFINITION,
  );
  const operation =
    operationName === undefined
      ? operations.length === 1
        ? operations[0]
        : undefined
      : operations.find((candidate) => candidate.name?.value === operationName);
  if (operation === undefined) return undefined;
  const root = schema.getRootType(operation.operation);
  if (root === undefined || root === null) return undefined;
  const read = getVariableValues(schema, operation.variableDefinitions ?? [], variables ?? {});
  if (read.coerced === undefined) return undefined;
  const values = read.coerced;
  const fragments = new Map(
    document.definitions
      .filter((definition) => definition.kind === Kind.FRAGMENT_DEFINITION)
      .map((fragment) => [fragment.name.value, fragment]),
  );
  const fields = root.getFields();

  const count = (set: SelectionSetNode, open: ReadonlySet<string>): number => {
    let rows = 0;
    for (const selection of set.selections) {
      if (!runs(selection, values)) continue;
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        rows += count(selection.selectionSet, open);
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(selection.name.value);
        // A fragment inside itself is not valid, and was refused; this only keeps the walk finite.
        if (fragment === undefined || open.has(selection.name.value)) continue;
        rows += count(fragment.selectionSet, new Set([...open, selection.name.value]));
      } else {
        const field = fields[selection.name.value];
        if (field?.extensions[PAGE_OF_A_LIST] !== true) continue;
        const limit: unknown = getArgumentValues(field, selection, values)['limit'];
        // A page that is no page (zero, negative) is refused by the data layer; here it must not lower the sum.
        rows += typeof limit === 'number' && limit >= 1 ? limit : DEFAULT_LIMIT;
      }
    }
    return rows;
  };
  try {
    return count(operation.selectionSet, new Set());
  } catch (error) {
    if (error instanceof GraphQLError) return undefined;
    throw error;
  }
}

export interface EngineOptions {
  /** Whether the schema answers introspection (ADR 0123). */
  readonly introspection: boolean;
}

/** What one request needs of the engine. Typed here once: envelop gives these as functions of any shape. */
export interface Engine {
  /** @throws GraphQLError for a document that does not parse; LimitExceededError for one with too many tokens */
  readonly parse: (source: string) => DocumentNode;
  /** @throws LimitExceededError for an operation over a limit */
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
export function createEngine(schema: GraphQLSchema, options: EngineOptions): () => Engine {
  const ourRules: Plugin = {
    onValidate({ addValidationRule }) {
      addValidationRule(OperationsOfTheSchemaRule);
      addValidationRule(OneMutationRule);
      if (!options.introspection) addValidationRule(NoIntrospectionRule);
    },
  };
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
