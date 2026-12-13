import type { CollectionDefinition } from '@skelacms/core';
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
}

type ParameterName = (typeof LIST_PARAMETERS)[number];

function parameter(name: ParameterName, locales: readonly string[]): Json {
  const schemas: Readonly<Record<ParameterName, Json>> = {
    locale: { type: 'string', enum: [...locales] },
    fallback: { type: 'string', enum: ['true'] },
    filter: { type: 'string', maxLength: MAX_FILTER_LENGTH, examples: ['{}'] },
    sort: { type: 'string', maxLength: MAX_SORT_LENGTH },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    after: { type: 'string' },
  };
  return { name, in: 'query', required: false, schema: schemas[name] };
}

const ID: Json = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
};

const IF_MATCH: Json = {
  name: 'If-Match',
  in: 'header',
  required: true,
  schema: { type: 'string', examples: ['"1"'] },
};

const jsonBody = (schema: Json): Json => ({
  required: true,
  content: { 'application/json': { schema } },
});

/** The body of a search: the parameters of a list, with the filter and the sort as values. */
function searchBody(locales: readonly string[]): Json {
  return jsonBody({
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
  });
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
  const query = (names: readonly ParameterName[]): Json[] =>
    names.map((name) => parameter(name, locales));
  const paths: Record<string, Json> = {};

  for (const collection of input.collections) {
    // The delivery API has a collection only when it has a published state.
    if (api === 'delivery' && !collection.drafts) continue;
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
      post: { requestBody: searchBody(locales), responses: responses('200') },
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
    if (api === 'admin') {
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
