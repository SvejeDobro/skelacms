import { describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { subscribers } from '../../testing/collections/subscribers/collection.ts';
import type { AdminHandle, DeliveryHandle } from '../database.ts';
import { listDocuments, readDocument } from '../reads/read-documents.ts';
import { publishedContext, workingContext } from '../request-context.ts';
import { publishDocument } from './publish-document.ts';
import { unpublishDocument } from './unpublish-document.ts';
import { withoutDrafts } from './without-drafts.ts';

// A collection without drafts has no publish (plan repository, ADR 0185).
// Each refusal here is made **before any SQL**: the contexts hold no
// database at all, so an operation that asked it anything would fail with
// DB_QUERY_FAILED, and not with the outcome these tests expect.

const NO_DATABASE = undefined as unknown;
const base = {
  actor: { kind: 'system' },
  locale: 'hr',
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
} as const;
const working = workingContext({
  ...base,
  timeZone: 'Europe/Zagreb',
  database: NO_DATABASE as AdminHandle,
});
const published = publishedContext({ ...base, database: NO_DATABASE as DeliveryHandle });
const ID = '0198a7f0-0000-7000-8000-000000000001';

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

const NO_DRAFTS = {
  collection: 'subscribers',
  problems: [
    {
      path: 'collection',
      rule: 'noDrafts',
      message:
        'The collection "subscribers" has no drafts, so a document of it is neither published nor unpublished: what is saved is the document.',
    },
  ],
};

describe('publish and unpublish of a collection without drafts', () => {
  test('a publish is refused with the rule "noDrafts", whatever it names', async () => {
    for (const target of [
      { id: ID, version: 1 },
      // Not even a version or an id is read first.
      { id: 'no id', version: 'no version' },
    ]) {
      const error = await refusal(publishDocument(working, subscribers, target as never));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.details).toEqual(NO_DRAFTS);
    }
  });

  test('an unpublish is refused the same way', async () => {
    for (const target of [ID, 'no id', undefined]) {
      const error = await refusal(unpublishDocument(working, subscribers, target));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.details).toEqual(NO_DRAFTS);
    }
  });

  test('the error is the one the routes of the admin API throw', () => {
    expect(withoutDrafts(subscribers).details).toEqual(NO_DRAFTS);
  });

  // The other half: with drafts the same call goes on to the database,
  // which these contexts do not have.
  test('a collection with drafts is not refused by this rule', async () => {
    const error = await refusal(publishDocument(working, articles, { id: ID, version: 1 }));
    expect(error.code).toBe('DB_QUERY_FAILED');
  });
});

describe('a read in "published" of a collection that has nothing there', () => {
  test('a list is answered NOT_FOUND, before the query is read', async () => {
    for (const input of [{}, { filter: { noSuchField: { eq: 1 } } }, 'not a query']) {
      const error = await refusal(listDocuments(published, subscribers, input));
      expect(error.code).toBe('NOT_FOUND');
      expect(error.details).toEqual({ collection: 'subscribers' });
    }
  });

  test('one document is answered NOT_FOUND', async () => {
    const error = await refusal(readDocument(published, subscribers, ID));
    expect(error.code).toBe('NOT_FOUND');
    expect(error.details).toEqual({ collection: 'subscribers' });
  });

  test('in "working" the same collection is read: the call goes on to the database', async () => {
    const error = await refusal(listDocuments(working, subscribers, {}));
    expect(error.code).toBe('DB_QUERY_FAILED');
  });
});
