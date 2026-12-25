import type { CollectionDefinition } from '@skelacms/core';
import { isReadIn } from '@skelacms/core/internal';
import { writeDescriptionSchema } from '@skelacms/core/write-description-schema';

import {
  DOCUMENT_PARAMETERS,
  LIST_PARAMETERS,
  MAX_FILTER_LENGTH,
  MAX_SORT_LENGTH,
  WRITE_PARAMETERS,
} from './read-parameters.ts';

// A minimal OpenAPI document of one of the two REST APIs (plan repository,
// ADR 0099), for the scan of the running server. It says which paths
// exist, what each takes, and what a write looks like. It has no
// descriptions and no schemas of responses.
//
// **It is written to a file and never served**, and nothing checks a
// request with it: the body of a write is the description schema of the
// core (ADR 0068), which holds patterns. This is the one module outside
// tests that may import that schema, and no route may import this module
// (two boundary rules).
//
// The document of the delivery API names no field at all, so it cannot
// name a private one.

type Json = Readonly<Record<string, unknown>>;

export interface OpenApiInput {
  /** Which API: the delivery API has the reads of the published state, the admin API everything. */
  readonly api: 'delivery' | 'admin';
  /** Where the server to scan listens, with the prefix of the API: `http://127.0.0.1:3000/api`. */
  readonly server: string;
  readonly locales: readonly string[];
  readonly collections: readonly CollectionDefinition[];
  /**
   * Values that only a running server has, for a scanner to start from: the
   * id of a document that exists, and a cursor that a list with the example
   * values of the other parameters gave. Without them a scanner sends a
   * word, and every such request ends at the check of its input.
   */
  readonly examples?: { readonly id?: string | undefined; readonly after?: string | undefined };
}

type ParameterName = (typeof LIST_PARAMETERS)[number];

function parameter(name: ParameterName, locales: readonly string[], after?: string): Json {
  const schemas: Readonly<Record<ParameterName, Json>> = {
    locale: { type: 'string', enum: [...locales] },
    fallback: { type: 'string', enum: ['true'] },
    filter: { type: 'string', maxLength: MAX_FILTER_LENGTH },
    sort: { type: 'string', maxLength: MAX_SORT_LENGTH },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    after: { type: 'string' },
  };
  const example = name === 'after' ? after : EXAMPLES[name];
  return {
    name,
    in: 'query',
    required: false,
    schema: schemas[name],
    ...(example === undefined ? {} : { example: name === 'locale' ? locales[0] : example }),
  };
}

// A value of each parameter that the API accepts for any collection, so
// that a scanner starts from a request that is answered and not refused.
// They name no field of a collection: a sort by a system time holds for
// every one. A cursor has no such value: it comes from a response, so the
// caller gives one, or none.
const EXAMPLES: Readonly<Partial<Record<ParameterName, string | number>>> = {
  locale: '',
  fallback: 'true',
  filter: '{}',
  sort: '-_updatedAt',
  limit: 10,
};

const idParameter = (example?: string): Json => ({
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
  ...(example === undefined ? {} : { example }),
});

const IF_MATCH: Json = {
  name: 'If-Match',
  in: 'header',
  required: true,
  schema: { type: 'string', examples: ['"1"'] },
};

const jsonBody = (schema: Json, example?: Json): Json => ({
  required: true,
  content: { 'application/json': { schema, ...(example === undefined ? {} : { example }) } },
});

/** The body of a search: the parameters of a list, with the filter and the sort as values. */
function searchBody(locales: readonly string[], after?: string): Json {
  // The same read as the example values of a list, so one cursor holds for both.
  const example = {
    locale: locales[0],
    fallback: true,
    filter: {},
    sort: [{ field: '_updatedAt', direction: 'desc' }],
    limit: 10,
    ...(after === undefined ? {} : { after }),
  };
  return jsonBody(searchSchema(locales), example);
}

function searchSchema(locales: readonly string[]): Json {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      locale: { type: 'string', enum: [...locales] },
      fallback: { const: true },
      filter: { type: 'object' },
      sort: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['field', 'direction'],
          properties: {
            field: { type: 'string' },
            direction: { enum: ['asc', 'desc'] },
          },
        },
      },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      after: { type: 'string' },
    },
  };
}

const responses = (success: '200' | '201'): Json => ({
  [success]: { description: 'The answer, as JSON.' },
  default: { description: 'A problem (RFC 9457), with a code.' },
});

/**
 * The OpenAPI document of one API for the collections of a project.
 *
 * The paths are those of `deliveryRoutes` and `adminRoutes`; a test holds
 * the two together, route by route.
 */
export function openApiDocument(input: OpenApiInput): Json {
  const { api, locales } = input;
  const after = input.examples?.after;
  const ID = idParameter(input.examples?.id);
  const query = (names: readonly ParameterName[]): Json[] =>
    names.map((name) => parameter(name, locales, after));
  const paths: Record<string, Json> = {};

  for (const collection of input.collections) {
    // The delivery API has a collection only when something of it is in
    // "published": one with drafts, and one without that is delivered (ADR 0186).
    if (api === 'delivery' && !isReadIn(collection, 'published')) continue;
    const path = `/${collection.name}`;
    const write = api === 'admin' ? jsonBody(writeDescriptionSchema(collection)) : undefined;

    paths[path] = {
      get: { parameters: query(LIST_PARAMETERS), responses: responses('200') },
      ...(write === undefined
        ? {}
        : {
            post: {
              parameters: query(WRITE_PARAMETERS),
              requestBody: write,
              responses: responses('201'),
            },
          }),
    };
    paths[`${path}/search`] = {
      post: { requestBody: searchBody(locales, after), responses: responses('200') },
    };
    paths[`${path}/{id}`] = {
      get: { parameters: [ID, ...query(DOCUMENT_PARAMETERS)], responses: responses('200') },
      ...(write === undefined
        ? {}
        : {
            patch: {
              parameters: [ID, IF_MATCH, ...query(WRITE_PARAMETERS)],
              requestBody: write,
              responses: responses('200'),
            },
          }),
    };
    // Only a collection with drafts has something to publish (ADR 0185).
    if (api === 'admin' && collection.drafts) {
      paths[`${path}/{id}/publish`] = {
        post: {
          parameters: [ID, IF_MATCH, ...query(WRITE_PARAMETERS)],
          responses: responses('200'),
        },
      };
      paths[`${path}/{id}/unpublish`] = {
        post: { parameters: [ID, ...query(WRITE_PARAMETERS)], responses: responses('200') },
      };
    }
  }

  return {
    openapi: '3.1.0',
    info: { title: `skela cms: the ${api} API`, version: '0.0.0' },
    servers: [{ url: input.server }],
    paths,
  };
}
