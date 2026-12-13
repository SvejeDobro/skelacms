import type { DocumentList } from '@skelacms/core';
import type { FastifyRequest } from 'fastify';

import { readFromBody, readFromUrl, type ReadRequest, type Refuse } from './read-parameters.ts';

// What the reads of the two APIs share (plan repository, ADR 0099): the
// body of a list, and the request of a search.

export function listBody(list: DocumentList<unknown>): {
  data: readonly unknown[];
  nextCursor?: string;
} {
  return {
    data: list.documents,
    ...(list.nextCursor === undefined ? {} : { nextCursor: list.nextCursor }),
  };
}

/** The request of a search: the query is in the body, and the URL takes no parameter. */
export function searchRequest(request: FastifyRequest, refuse: Refuse): ReadRequest {
  readFromUrl(request.query, refuse, 'document');
  if (Object.keys(request.query as object).length > 0) {
    throw refuse(400, 'query', 'unknown', 'A search takes its parameters in the body.');
  }
  return readFromBody(request.body, refuse);
}
