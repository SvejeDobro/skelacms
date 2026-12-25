import { describe, expectTypeOf, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { articles } from '../../testing/collections/articles/collection.ts';
import type { subscribers } from '../../testing/collections/subscribers/collection.ts';
import type { DocumentStatus, WrittenDocument } from '../writes/written-document.ts';
import type { ReadDocument } from './read-documents.ts';

// These tests assert types. They fail in "pnpm typecheck", not at run time.
// The system fields of a document in the two perspectives (plan repository,
// ADR 0062, 0088).

type Working = ReadDocument<typeof articles, 'working'>;
type Published = ReadDocument<typeof articles, 'published'>;

describe('a document of the working state', () => {
  test('has its version, its status and when it was published, or null for a draft', () => {
    expectTypeOf<Working['_version']>().toEqualTypeOf<number>();
    expectTypeOf<Working['_status']>().toEqualTypeOf<DocumentStatus>();
    expectTypeOf<Working['_status']>().toEqualTypeOf<'draft' | 'published' | 'changed'>();
    expectTypeOf<Working['_publishedAt']>().toEqualTypeOf<string | null>();
  });

  test('is one shape, whether a read or a write returned it', () => {
    expectTypeOf<Working>().toEqualTypeOf<WrittenDocument<typeof articles>>();
  });
});

describe('a document of the published state', () => {
  test('says when it was published, and has no status and no counter of versions', () => {
    expectTypeOf<Published['_publishedAt']>().toEqualTypeOf<string>();
    expectTypeOf<Published>().not.toHaveProperty('_status');
    expectTypeOf<Published>().not.toHaveProperty('_version');
    expectTypeOf<Published>().not.toHaveProperty('_publishedVersion');
  });
});

describe('a collection without drafts', () => {
  type LogEntries = CollectionDefinition<
    'logEntries',
    false,
    { readonly message: { readonly id: 'fld_bbbbbbbb'; readonly type: 'text' } }
  >;

  test('has no published state to speak of', () => {
    type Entry = ReadDocument<LogEntries, 'working'>;
    expectTypeOf<Entry['_version']>().toEqualTypeOf<number>();
    expectTypeOf<Entry>().not.toHaveProperty('_status');
    expectTypeOf<Entry>().not.toHaveProperty('_publishedAt');
  });
});

// The collection of the test project that the tests over HTTP hold the
// same of (packages/server/src/without-drafts.integration.test.ts).
describe('the test collection without drafts (ADR 0185)', () => {
  test('a document read or written has no status and no time of a publish', () => {
    type Subscriber = ReadDocument<typeof subscribers, 'working'>;
    expectTypeOf<Subscriber['_version']>().toEqualTypeOf<number>();
    expectTypeOf<Subscriber>().not.toHaveProperty('_status');
    expectTypeOf<Subscriber>().not.toHaveProperty('_publishedAt');
    expectTypeOf<WrittenDocument<typeof subscribers>>().not.toHaveProperty('_status');
    expectTypeOf<WrittenDocument<typeof subscribers>>().not.toHaveProperty('_publishedAt');
  });
});

// ADR 0186: a collection without drafts that is delivered is read in
// "published", and its document there has no time of a publish.
describe('a collection without drafts, in the published state', () => {
  test('a document has its id and its two times, and no time of a publish, no status and no version', () => {
    type Subscriber = ReadDocument<typeof subscribers, 'published'>;
    expectTypeOf<Subscriber['id']>().toEqualTypeOf<string>();
    expectTypeOf<Subscriber['_createdAt']>().toEqualTypeOf<string>();
    expectTypeOf<Subscriber['_updatedAt']>().toEqualTypeOf<string>();
    expectTypeOf<Subscriber>().not.toHaveProperty('_publishedAt');
    expectTypeOf<Subscriber>().not.toHaveProperty('_status');
    expectTypeOf<Subscriber>().not.toHaveProperty('_version');
  });

  test('a private field is not in it, and a public one is', () => {
    type Subscriber = ReadDocument<typeof subscribers, 'published'>;
    expectTypeOf<Subscriber>().not.toHaveProperty('email');
    expectTypeOf<Subscriber['name']>().toEqualTypeOf<string>();
  });
});

describe('a collection whose type does not say whether it has drafts', () => {
  test('may have a status', () => {
    type Any = ReadDocument<CollectionDefinition, 'working'>;
    expectTypeOf<Any['_status']>().toEqualTypeOf<DocumentStatus | undefined>();
  });

  test('may have a time of a publish in the published state', () => {
    type Any = ReadDocument<CollectionDefinition, 'published'>;
    expectTypeOf<Any['_publishedAt']>().toEqualTypeOf<string | undefined>();
  });
});
