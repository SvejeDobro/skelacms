import type { CollectionDefinition } from '@skelacms/core';
import { printSchema } from 'graphql';

import { buildSchema, type GraphqlApi, type Resolve } from './build-schema.ts';

const never: Resolve = () => {
  throw new TypeError('A schema that was built to be printed runs nothing.');
};

/**
 * The schema of one API in the schema language of GraphQL, for a tool
 * that reads it from a file: the scan of the running server today. It is
 * the schema the server answers with, from the same builder; nothing of
 * it runs.
 */
export function schemaAsText(
  api: GraphqlApi,
  collections: readonly CollectionDefinition[],
): string {
  const schema = buildSchema({
    api,
    collections,
    resolvers: {
      list: never,
      byId: never,
      create: never,
      update: never,
      publish: never,
      unpublish: never,
    },
  });
  return `${printSchema(schema)}\n`;
}
