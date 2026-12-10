import { describe, expectTypeOf, test } from 'vitest';

import type { articles } from '../testing/collections/articles/collection.ts';
import type { CollectionDefinition } from './collection-definition.ts';
import type { InferDocument } from './infer-document.ts';

// These tests assert types. They fail in "pnpm typecheck", not at run time.

type Status = 'idea' | 'writing' | 'ready';

describe('InferDocument for a collection with drafts', () => {
  test('the working type lets fields that are required only on publish be empty', () => {
    expectTypeOf<InferDocument<typeof articles>>().toEqualTypeOf<{
      readonly id: string;
      readonly title: string;
      readonly slug: string | null;
      readonly body: string | null;
      readonly status: Status;
      readonly publishedOn: string | null;
    }>();
  });

  test('the published type has every required field set', () => {
    expectTypeOf<InferDocument<typeof articles, 'published'>>().toEqualTypeOf<{
      readonly id: string;
      readonly title: string;
      readonly slug: string;
      readonly body: string | null;
      readonly status: Status;
      readonly publishedOn: string;
    }>();
  });
});

describe('InferDocument for a collection without drafts', () => {
  type LogEntries = CollectionDefinition<
    'logEntries',
    false,
    {
      readonly message: {
        readonly id: 'fld_bbbbbbbb';
        readonly type: 'text';
        readonly required: true;
      };
      readonly note: { readonly id: 'fld_cccccccc'; readonly type: 'text' };
    }
  >;

  test('a required field is set in both perspectives, because it is checked on save', () => {
    interface Expected {
      readonly id: string;
      readonly message: string;
      readonly note: string | null;
    }

    expectTypeOf<InferDocument<LogEntries>>().toEqualTypeOf<Expected>();
    expectTypeOf<InferDocument<LogEntries, 'published'>>().toEqualTypeOf<Expected>();
  });
});
