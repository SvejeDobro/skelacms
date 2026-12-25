import {
  type CollectionDefinition,
  type FieldType,
  type FilterOperator,
  graphqlNames,
  isSortable,
  type ListType,
  type ReadableField,
  readableFields,
  type ReadableType,
  SHARED_GRAPHQL_TYPES,
  writableFields,
} from '@skelacms/core';
import { filterOperatorsOf, isReadIn, valueMembersOf } from '@skelacms/core/internal';

import { PAGE_OF_A_LIST } from './engine.ts';
import { isMembers } from './field-types/graphql-part.ts';
import { forEveryFieldType, forEveryListType } from './field-types/graphql-parts.ts';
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
  // Of a list: one value, or a list of them (ADR 0182). graphql-js takes
  // one value where a list is expected, as the specification has it.
  if (operator === 'in' || operator === 'hasAll' || operator === 'hasAny') return listOf(value);
  if (operator === 'null') return GraphQLBoolean;
  return value;
}

/** How a value of one field type stands in a schema: in a document, in the input of a write, and in a filter. */
interface TypesOfAValue {
  readonly output: GraphQLOutputType;
  readonly input: GraphQLInputType;
  readonly filter: GraphQLInputObjectType;
}

/** The types that belong to no collection. Made anew for each schema: a type belongs to one. */
function sharedTypes(): {
  sortDirection: GraphQLEnumType;
  documentStatus: GraphQLEnumType;
  values: Readonly<Record<FieldType, TypesOfAValue>>;
  lists: Readonly<Record<ListType, TypesOfAValue>>;
  systemFilters: Readonly<Record<'id' | 'time', GraphQLInputObjectType>>;
} {
  const filter = (
    type: ReadableType,
    value: GraphQLScalarType,
    parts: Readonly<Record<string, { type: GraphQLInputObjectType }>> = {},
  ): GraphQLInputObjectType =>
    new GraphQLInputObjectType({
      name: SHARED_GRAPHQL_TYPES.filters[type],
      fields: {
        ...parts,
        ...Object.fromEntries(
          filterOperatorsOf(type).map((operator) => [
            operator,
            { type: operatorType(operator, value) },
          ]),
        ),
      },
    });
  // A value that is an object (ADR 0149): one type and one input with its
  // members, each required, and a filter by its parts (ADR 0168). The
  // names of the types, the members and the type of each part are the
  // core's; how a member travels is the part's of this package.
  const ofMembers = (
    type: FieldType,
    scalars: Readonly<Record<string, GraphQLScalarType>>,
  ): TypesOfAValue => {
    const names = SHARED_GRAPHQL_TYPES.values[type];
    const members = valueMembersOf(type);
    if (names === undefined || members === undefined) {
      throw new Error(
        `The core gives no names or no members for a value of "${type}" that is an object.`,
      );
    }
    const scalarOf = (member: string): GraphQLScalarType => {
      const scalar = scalars[member];
      if (scalar === undefined) {
        throw new Error(`The GraphQL part of "${type}" does not say how "${member}" travels.`);
      }
      return scalar;
    };
    const fields = Object.fromEntries(
      members.map((member) => [member.name, { type: required(scalarOf(member.name)) }]),
    );
    return {
      output: new GraphQLObjectType({ name: names.output, fields }),
      input: new GraphQLInputObjectType({ name: names.input, fields }),
      // Of the field itself the filter has only `null`: `operatorType` never
      // reads the scalar for it.
      filter: filter(
        type,
        GraphQLBoolean,
        Object.fromEntries(
          members.map((member) => [
            member.name,
            { type: filter(member.type, scalarOf(member.name)) },
          ]),
        ),
      ),
    };
  };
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
    values: forEveryFieldType((type, part) =>
      isMembers(part.value)
        ? ofMembers(type, part.value.members)
        : { output: part.value, input: part.value, filter: filter(type, part.value) },
    ),
    // A field whose value is a list (ADR 0180): a list of its elements in
    // and out, never with an empty place, and a filter that asks about the
    // elements (ADR 0182).
    lists: forEveryListType((type, part) => {
      if (isMembers(part.value)) {
        throw new Error(`The elements of a list of "${type}" travel as one scalar.`);
      }
      return {
        output: listOf(part.value),
        input: listOf(part.value),
        filter: filter(type, part.value),
      };
    }),
    // The system fields are no field types. Their values travel as text, as in REST.
    systemFilters: { id: filter('id', GraphQLString), time: filter('time', GraphQLString) },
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

type Shared = ReturnType<typeof sharedTypes>;

/**
 * The types of a field of a collection, or nothing for a system field: a
 * list of fields a query may name holds both, and no part of a value.
 */
function valueTypes(field: ReadableField, shared: Shared): TypesOfAValue | undefined {
  // By how a query reads the field: a field type, or a type of list for a
  // field that holds one.
  const types: Readonly<Record<string, TypesOfAValue>> = { ...shared.values, ...shared.lists };
  return Object.hasOwn(types, field.type) ? types[field.type] : undefined;
}

/** The type of a field in a document. A field of a collection may be empty; a system field never is. */
function outputType(field: ReadableField, shared: Shared): GraphQLOutputType {
  if (field.type === 'id') return required(GraphQLID);
  if (field.type === 'time') return required(GraphQLString);
  const types = valueTypes(field, shared);
  if (types === undefined) throw new Error('A field of a document is of a field type.');
  return types.output;
}

/** The filter of a field a query may name. */
function filterType(field: ReadableField, shared: Shared): GraphQLInputObjectType {
  if (field.type === 'id' || field.type === 'time') return shared.systemFilters[field.type];
  const types = valueTypes(field, shared);
  if (types === undefined) throw new Error('A field of a filter is of a field type.');
  return types.filter;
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
    // The delivery API has a collection only when something of it is in
    // "published": one with drafts, and one without that is delivered (ADR 0186).
    if (api === 'delivery' && !isReadIn(collection, 'published')) continue;
    const names = graphqlNames(collection);
    const fields = [...readableFields(collection, perspective).values()];

    const document = new GraphQLObjectType({
      name: names.types.document,
      fields: {
        ...Object.fromEntries(
          fields.map((field) => [field.name, { type: outputType(field, shared) }]),
        ),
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
          fields.map((field) => [field.name, { type: filterType(field, shared) }]),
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
      // What a write takes for a field is what a read gives for it: the
      // input of its value, by the same list of fields.
      const inputOf = (name: string): GraphQLInputType => {
        const field = fields.find((one) => one.name === name);
        const types = field === undefined ? undefined : valueTypes(field, shared);
        if (types === undefined) throw new Error('A field of a write is of a field type.');
        return types.input;
      };
      const input = (name: string): GraphQLInputObjectType =>
        new GraphQLInputObjectType({
          name,
          fields: Object.fromEntries(
            writableFields(collection).map(({ name: field }) => [field, { type: inputOf(field) }]),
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
