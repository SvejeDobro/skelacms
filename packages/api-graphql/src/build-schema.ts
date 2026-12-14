import {
  type CollectionDefinition,
  type FilterOperator,
  graphqlNames,
  isSortable,
  type ReadableField,
  readableFields,
  type ReadableType,
  SHARED_GRAPHQL_TYPES,
  writableFields,
} from '@skelacms/core';
import { filterOperatorsOf } from '@skelacms/core/internal';

import { PAGE_OF_A_LIST } from './engine.ts';
import { forEveryFieldType, GRAPHQL_PARTS } from './field-types/graphql-parts.ts';
import {
  GraphQLBoolean,
  GraphQLEnumType,
  type GraphQLFieldConfig,
  type GraphQLFieldConfigArgumentMap,
  GraphQLID,
  GraphQLInputObjectType,
  type GraphQLInputType,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
} from 'graphql';

// The two GraphQL schemas, built from the collection definitions (plan
// repository, ADR 0118, 0119, 0121).
//
// A schema is built for one API and so for one perspective: the delivery
// schema reads `published` and has no mutation type, the admin schema works
// on `working`. **The perspective is never an argument.**
//
// This module decides nothing about a collection. Each thing it needs to
// know it asks the core:
// - the names: `graphqlNames`, the function the config validator checks;
// - the fields of a type, a filter and a sort: `readableFields` of the
//   perspective, so a field that is private in `published` has no member
//   anywhere in the delivery schema (ADR 0074);
// - what a list may be sorted by: `isSortable`;
// - the operators of a filter: `filterOperatorsOf`;
// - the fields of a write: `writableFields`.
//
// How a value of a field type travels it asks `GRAPHQL_PARTS`, the
// registry of this package (ADR 0146). No field type is named here.
//
// It runs nothing either: what a field does is given, as `Resolvers`.

export type GraphqlApi = 'delivery' | 'admin';

/** What a field of `Query` or `Mutation` is asked with: its arguments, and the context of the request. */
export type Resolve = (
  collection: CollectionDefinition,
  args: Readonly<Record<string, unknown>>,
  context: unknown,
) => unknown;

/** What the fields do. The schema builder calls none of them. */
export interface Resolvers {
  readonly list: Resolve;
  readonly byId: Resolve;
  /** The admin schema only. */
  readonly create: Resolve;
  readonly update: Resolve;
  readonly publish: Resolve;
  readonly unpublish: Resolve;
}

export interface SchemaOptions {
  readonly api: GraphqlApi;
  readonly collections: readonly CollectionDefinition[];
  readonly resolvers: Resolvers;
}

const required = <Type extends GraphQLInputType | GraphQLOutputType>(
  type: Type,
): GraphQLNonNull<Type> => new GraphQLNonNull(type);

const listOf = <Type extends GraphQLInputType | GraphQLOutputType>(
  type: Type,
): GraphQLList<GraphQLNonNull<Type>> => new GraphQLList(required(type));

/** An operator of a filter as a member of an input, for values that travel as `value`. */
function operatorType(operator: FilterOperator, value: GraphQLScalarType): GraphQLInputType {
  if (operator === 'in') return listOf(value);
  if (operator === 'null') return GraphQLBoolean;
  return value;
}

/** The types that belong to no collection. Made anew for each schema: a type belongs to one. */
function sharedTypes(): {
  sortDirection: GraphQLEnumType;
  documentStatus: GraphQLEnumType;
  filters: Readonly<Record<ReadableType, GraphQLInputObjectType>>;
} {
  const filter = (type: ReadableType, value: GraphQLScalarType): GraphQLInputObjectType =>
    new GraphQLInputObjectType({
      name: SHARED_GRAPHQL_TYPES.filters[type],
      fields: Object.fromEntries(
        filterOperatorsOf(type).map((operator) => [
          operator,
          { type: operatorType(operator, value) },
        ]),
      ),
    });
  return {
    sortDirection: new GraphQLEnumType({
      name: SHARED_GRAPHQL_TYPES.sortDirection,
      values: { asc: { value: 'asc' }, desc: { value: 'desc' } },
    }),
    // Exactly these three, for good (ADR 0088).
    documentStatus: new GraphQLEnumType({
      name: SHARED_GRAPHQL_TYPES.documentStatus,
      values: {
        draft: { value: 'draft' },
        published: { value: 'published' },
        changed: { value: 'changed' },
      },
    }),
    filters: {
      ...forEveryFieldType((type, part) => filter(type, part.value)),
      // The system fields are no field types. Their values travel as text, as in REST.
      id: filter('id', GraphQLString),
      time: filter('time', GraphQLString),
    },
  };
}

/** The system fields a document has that no query names, by perspective (ADR 0062, 0088). */
function unnamedSystemFields(
  api: GraphqlApi,
  collection: CollectionDefinition,
  status: GraphQLEnumType,
): Record<string, { type: GraphQLOutputType }> {
  if (api === 'delivery') return {};
  return {
    _version: { type: required(GraphQLInt) },
    ...(collection.drafts
      ? { _status: { type: required(status) }, _publishedAt: { type: GraphQLString } }
      : {}),
  };
}

/** The type of a field in a document. A field of a collection may be empty; a system field never is. */
function outputType(field: ReadableField): GraphQLOutputType {
  if (field.type === 'id') return required(GraphQLID);
  if (field.type === 'time') return required(GraphQLString);
  return GRAPHQL_PARTS[field.type].value;
}

const READ_ARGUMENTS: GraphQLFieldConfigArgumentMap = {
  locale: { type: GraphQLString },
  fallback: { type: GraphQLBoolean },
};

/**
 * The schema of one API for the collections of a project.
 *
 * The definitions must have passed the config validator: it refuses the
 * sets of names graphql-js would refuse here (ADR 0120).
 */
export function buildSchema(options: SchemaOptions): GraphQLSchema {
  const { api, resolvers } = options;
  const perspective = api === 'delivery' ? 'published' : 'working';
  const shared = sharedTypes();
  const queries = new Map<string, GraphQLFieldConfig<unknown, unknown>>();
  const mutations = new Map<string, GraphQLFieldConfig<unknown, unknown>>();
  // graphql-js refuses two types of one name. Two fields of one name it
  // never sees: the second would replace the first, and a collection would
  // answer under the name of another. The validator refuses such a set
  // (ADR 0120); reaching this is an error of the program.
  const add = (
    fields: Map<string, GraphQLFieldConfig<unknown, unknown>>,
    name: string,
    field: GraphQLFieldConfig<unknown, unknown>,
  ): void => {
    if (fields.has(name)) {
      throw new Error(
        `Two collections give the GraphQL field "${name}". The config validator refuses this, and it was not run.`,
      );
    }
    fields.set(name, field);
  };
  const ask =
    (resolve: Resolve, collection: CollectionDefinition) =>
    (_source: unknown, args: Readonly<Record<string, unknown>>, context: unknown): unknown =>
      resolve(collection, args, context);

  for (const collection of options.collections) {
    // The delivery API has a collection only when it has a published state.
    if (api === 'delivery' && !collection.drafts) continue;
    const names = graphqlNames(collection);
    const fields = [...readableFields(collection, perspective).values()];

    const document = new GraphQLObjectType({
      name: names.types.document,
      fields: {
        ...Object.fromEntries(fields.map((field) => [field.name, { type: outputType(field) }])),
        ...unnamedSystemFields(api, collection, shared.documentStatus),
      },
    });
    const list = new GraphQLObjectType({
      name: names.types.list,
      fields: { items: { type: required(listOf(document)) }, nextCursor: { type: GraphQLString } },
    });
    const filter: GraphQLInputObjectType = new GraphQLInputObjectType({
      name: names.types.filter,
      fields: () => ({
        ...Object.fromEntries(
          fields.map((field) => [field.name, { type: shared.filters[field.type] }]),
        ),
        and: { type: listOf(filter) },
        or: { type: listOf(filter) },
        not: { type: filter },
      }),
    });
    const sortField = new GraphQLEnumType({
      name: names.types.sortField,
      values: Object.fromEntries(
        fields.filter(isSortable).map((field) => [field.name, { value: field.name }]),
      ),
    });
    const sort = new GraphQLInputObjectType({
      name: names.types.sort,
      fields: {
        field: { type: required(sortField) },
        direction: { type: required(shared.sortDirection) },
      },
    });

    add(queries, names.queries.list, {
      type: required(list),
      args: {
        ...READ_ARGUMENTS,
        filter: { type: filter },
        sort: { type: listOf(sort) },
        limit: { type: GraphQLInt },
        after: { type: GraphQLString },
      },
      // What the limit of rows counts (ADR 0127).
      extensions: { [PAGE_OF_A_LIST]: true },
      resolve: ask(resolvers.list, collection),
    });
    // A document that does not exist is null, not an error (ADR 0119).
    add(queries, names.queries.byId, {
      type: document,
      args: { id: { type: required(GraphQLID) }, ...READ_ARGUMENTS },
      resolve: ask(resolvers.byId, collection),
    });

    if (api === 'admin') {
      const input = (name: string): GraphQLInputObjectType =>
        new GraphQLInputObjectType({
          name,
          fields: Object.fromEntries(
            writableFields(collection).map(({ name: field, rules }) => [
              field,
              { type: GRAPHQL_PARTS[rules.type].value },
            ]),
          ),
        });
      const id = { type: required(GraphQLID) };
      const version = { type: required(GraphQLInt) };
      const locale = { type: GraphQLString };

      add(mutations, names.mutations.create, {
        type: required(document),
        args: { locale, data: { type: required(input(names.types.createInput)) } },
        resolve: ask(resolvers.create, collection),
      });
      add(mutations, names.mutations.update, {
        type: required(document),
        args: { id, version, locale, data: { type: required(input(names.types.updateInput)) } },
        resolve: ask(resolvers.update, collection),
      });
      // Only a collection with drafts has something to publish.
      if (collection.drafts) {
        add(mutations, names.mutations.publish, {
          type: required(document),
          args: { id, version },
          resolve: ask(resolvers.publish, collection),
        });
        add(mutations, names.mutations.unpublish, {
          type: required(document),
          args: { id },
          resolve: ask(resolvers.unpublish, collection),
        });
      }
    }
  }

  return new GraphQLSchema({
    query: new GraphQLObjectType({ name: 'Query', fields: Object.fromEntries(queries) }),
    // The delivery schema has no mutation type at all (ADR 0118).
    ...(api === 'admin' && mutations.size > 0
      ? {
          mutation: new GraphQLObjectType({
            name: 'Mutation',
            fields: Object.fromEntries(mutations),
          }),
        }
      : {}),
  });
}
