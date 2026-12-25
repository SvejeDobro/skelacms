import {
  GRAPHQL_FILTER_NAMES,
  GRAPHQL_LIST_FILTER_NAMES,
  GRAPHQL_PART_FILTER_NAMES,
  GRAPHQL_SCALAR_NAMES,
  GRAPHQL_VALUE_NAMES,
} from './field-types/schema-parts.ts';

/**
 * Every name the GraphQL schemas make from a collection (plan repository,
 * ADR 0119, 0120, 0121).
 *
 * **This is the one place that gives those names.** The config validator
 * uses it to refuse a clash before the server starts, and the schema
 * builder of `@skelacms/api-graphql` uses it to name what it builds. A name
 * made anywhere else is a name the validator cannot see.
 */
export interface GraphqlNames {
  /** What every type of the collection starts with: given, or the name with a capital letter. */
  readonly typeName: string;
  readonly types: {
    readonly document: string;
    readonly list: string;
    readonly filter: string;
    readonly sort: string;
    readonly sortField: string;
    readonly createInput: string;
    readonly updateInput: string;
  };
  /** Always made from the name of the collection, the word of the REST path. */
  readonly queries: { readonly list: string; readonly byId: string };
  /** Made from the type name. */
  readonly mutations: {
    readonly create: string;
    readonly update: string;
    readonly publish: string;
    readonly unpublish: string;
  };
}

/** The types of a schema that belong to no collection. */
export const SHARED_GRAPHQL_TYPES = {
  sortDirection: 'SortDirection',
  documentStatus: 'DocumentStatus',
  /** The operators of a filter, one input for each type of value (ADR 0075). */
  filters: {
    // Of the field types: each part of the schema layer gives its own (ADR 0146).
    ...GRAPHQL_FILTER_NAMES,
    // Of the parts of a value of several columns (ADR 0168).
    ...GRAPHQL_PART_FILTER_NAMES,
    // Of a field whose value is a list (ADR 0182).
    ...GRAPHQL_LIST_FILTER_NAMES,
    // Of the system fields, which are no field types.
    id: 'IdFilter',
    time: 'TimeFilter',
  },
  /** For a field type whose value is an object: its type in a document, and its input (ADR 0149). */
  values: GRAPHQL_VALUE_NAMES,
  /** For a field type whose value is a scalar of our own (ADR 0176). */
  scalars: GRAPHQL_SCALAR_NAMES,
} as const;

/** Names of types a collection may not produce: GraphQL's own, the roots, and ours. */
export const TAKEN_GRAPHQL_TYPE_NAMES: readonly string[] = [
  'String',
  'Int',
  'Float',
  'Boolean',
  'ID',
  'Query',
  'Mutation',
  'Subscription',
  SHARED_GRAPHQL_TYPES.sortDirection,
  SHARED_GRAPHQL_TYPES.documentStatus,
  ...Object.values(SHARED_GRAPHQL_TYPES.filters),
  ...Object.values(SHARED_GRAPHQL_TYPES.values).flatMap(({ output, input }) => [output, input]),
  ...Object.values(SHARED_GRAPHQL_TYPES.scalars),
];

export const MAX_GRAPHQL_TYPE_NAME_LENGTH = 60;

export const GRAPHQL_TYPE_NAME_SHAPE = `a type name starts with an uppercase letter, contains only the letters a to z and digits, and is at most ${String(MAX_GRAPHQL_TYPE_NAME_LENGTH)} characters long, for example "Article"`;

/** Whether a `graphql.typeName` has the form of ADR 0119. */
export function isValidGraphqlTypeName(name: string): boolean {
  return /^[A-Z][a-zA-Z0-9]*$/.test(name) && name.length <= MAX_GRAPHQL_TYPE_NAME_LENGTH;
}

/** What names a collection: its name, and the type name it may give. */
export interface NamedForGraphql {
  readonly name: string;
  readonly graphql?: { readonly typeName: string } | undefined;
}

const capitalized = (name: string): string => name.slice(0, 1).toUpperCase() + name.slice(1);

export function graphqlNames(collection: NamedForGraphql): GraphqlNames {
  const typeName = collection.graphql?.typeName ?? capitalized(collection.name);
  return {
    typeName,
    types: {
      document: typeName,
      list: `${typeName}List`,
      filter: `${typeName}Filter`,
      sort: `${typeName}Sort`,
      sortField: `${typeName}SortField`,
      createInput: `${typeName}CreateInput`,
      updateInput: `${typeName}UpdateInput`,
    },
    queries: { list: collection.name, byId: `${collection.name}ById` },
    mutations: {
      create: `create${typeName}`,
      update: `update${typeName}`,
      publish: `publish${typeName}`,
      unpublish: `unpublish${typeName}`,
    },
  };
}

export interface GraphqlNameClash {
  /** The position, in the list given, of the collection that is reported: the later of the two. */
  readonly index: number;
  /** Where in its definition the name comes from. */
  readonly path: 'name' | 'graphql.typeName';
  readonly message: string;
}

const WHAT_A_TYPE_IS: Readonly<Record<keyof GraphqlNames['types'], string>> = {
  document: 'the type',
  list: 'the list',
  filter: 'the filter',
  sort: 'the sort',
  sortField: 'the sort fields',
  createInput: 'the input of a create',
  updateInput: 'the input of an update',
};
const WHAT_A_QUERY_IS: Readonly<Record<keyof GraphqlNames['queries'], string>> = {
  list: 'the list',
  byId: 'the read of one document',
};

/**
 * Where two collections, or a collection and GraphQL itself, would give
 * the same name (ADR 0120). The types of a schema share one set of names,
 * and so do the fields of `Query` and those of `Mutation`. Every name a
 * collection could have in either schema is counted, whether or not the
 * collection is in that schema: one rule, which does not move when a
 * collection gets drafts.
 *
 * A name is reported once, on the later collection, and names both sources.
 */
export function graphqlNameClashes(collections: readonly NamedForGraphql[]): GraphqlNameClash[] {
  const clashes: GraphqlNameClash[] = [];
  const types = new Map<string, string>(
    TAKEN_GRAPHQL_TYPE_NAMES.map((name) => [name, 'a type that GraphQL or the system has']),
  );
  const queries = new Map<string, string>();
  const mutations = new Map<string, string>();

  collections.forEach((collection, index) => {
    const names = graphqlNames(collection);
    const given = collection.graphql?.typeName !== undefined;
    const typePath = given ? 'graphql.typeName' : 'name';
    const of = `of the collection "${collection.name}"`;
    const reported = new Set<string>();

    const claim = (
      taken: Map<string, string>,
      name: string,
      source: string,
      path: GraphqlNameClash['path'],
      kind: string,
    ): void => {
      const first = taken.get(name);
      if (first === undefined) {
        taken.set(name, source);
        return;
      }
      // One collection whose every type clashes says so once per place.
      if (reported.has(path)) return;
      reported.add(path);
      clashes.push({
        index,
        path,
        message:
          `${capitalized(source)} and ${first} both give the GraphQL ${kind} "${name}". ` +
          (path === 'name' && !given && kind === 'type'
            ? 'Rename the collection, or give it a type name of its own with "graphql: { typeName }".'
            : path === 'graphql.typeName'
              ? 'Choose another type name.'
              : 'Rename the collection.'),
      });
    };

    // No name here can start with "__", which is GraphQL's own: a name of a
    // collection starts with a letter, and so does a type name.
    for (const key of Object.keys(names.types) as (keyof GraphqlNames['types'])[]) {
      claim(types, names.types[key], `${WHAT_A_TYPE_IS[key]} ${of}`, typePath, 'type');
    }
    for (const key of Object.keys(names.queries) as (keyof GraphqlNames['queries'])[]) {
      claim(queries, names.queries[key], `${WHAT_A_QUERY_IS[key]} ${of}`, 'name', 'query');
    }
    for (const name of Object.values(names.mutations)) {
      claim(mutations, name, `a mutation ${of}`, typePath, 'mutation');
    }
  });
  return clashes;
}
