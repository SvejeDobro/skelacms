import { describe, expect, expectTypeOf, test } from 'vitest';

import { articles } from '../testing/articles-collection.ts';
import { defineCollection, type CollectionDefinition } from './collection-definition.ts';

const labels = { singular: { en: 'Note' }, plural: { en: 'Notes' } };

describe('defineCollection', () => {
  test('returns the definition unchanged', () => {
    const definition = {
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      fields: {},
    } as const;

    expect(defineCollection(definition)).toBe(definition);
  });

  test('keeps the exact types of the literals without "as const"', () => {
    expectTypeOf(articles.name).toEqualTypeOf<'articles'>();
    expectTypeOf(articles.drafts).toEqualTypeOf<true>();
    expectTypeOf(articles.fields.title.type).toEqualTypeOf<'text'>();
    expectTypeOf(articles.fields.title.required).toEqualTypeOf<'always'>();
    expectTypeOf(articles.fields.status.options[1].value).toEqualTypeOf<'writing'>();
  });

  test('every definition is assignable to the type for "any collection"', () => {
    expectTypeOf(articles).toExtend<CollectionDefinition>();
  });

  test('keeps the order of the fields, which is the form order', () => {
    expect(Object.keys(articles.fields)).toEqual([
      'title',
      'slug',
      'body',
      'status',
      'publishedOn',
    ]);
  });
});

describe('what the type of a definition rejects', () => {
  test('a field type that does not exist', () => {
    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      fields: {
        // @ts-expect-error -- "combinations" is reserved, not implemented
        variants: { id: 'fld_aaaaaaaa', type: 'combinations' },
      },
    });
  });

  test('a title, sort or search field that is not a field of the collection', () => {
    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      // @ts-expect-error -- there is no field named "heading"
      titleField: 'heading',
      // @ts-expect-error -- there is no field named "createdOn"
      defaultSort: [{ field: 'createdOn', direction: 'asc' }],
      fields: { text: { id: 'fld_aaaaaaaa', type: 'text' } },
    });
  });

  test('an option that belongs to another field type', () => {
    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      fields: {
        // @ts-expect-error -- "now" is a default for dates, not for text
        text: { id: 'fld_aaaaaaaa', type: 'text', defaultFrom: 'now' },
      },
    });
  });

  test('another version of the definition format', () => {
    defineCollection({
      // @ts-expect-error -- this code understands version 1 only
      schemaVersion: 2,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      fields: {},
    });
  });
});
