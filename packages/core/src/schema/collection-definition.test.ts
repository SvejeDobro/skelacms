import { describe, expect, expectTypeOf, test } from 'vitest';

import { articles } from '../testing/collections/articles/collection.ts';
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
      'internalNotes',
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

  test('a unique constraint or an index over a field the collection does not have', () => {
    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      unique: [
        { fields: ['text', 'day'] },
        // @ts-expect-error -- there is no field named "date"
        { fields: ['text', 'date'] },
      ],
      indexes: [
        // @ts-expect-error -- there is no field named "txt"
        { fields: ['txt', 'day'] },
        // @ts-expect-error -- a condition is not an option yet (ADR 0157)
        { fields: ['day', 'text'], where: {} },
      ],
      fields: {
        text: { id: 'fld_aaaaaaaa', type: 'text' },
        day: { id: 'fld_aaaaaaab', type: 'date' },
      },
    });
  });

  test('"delivery" beside "drafts: true", whatever its value (ADR 0186)', () => {
    const delivered = defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      delivery: true,
      fields: {},
    });
    expectTypeOf(delivered.delivery).toEqualTypeOf<boolean | undefined>();
    expectTypeOf(delivered).toExtend<CollectionDefinition>();

    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: true,
      // @ts-expect-error -- a collection with drafts is delivered by publishing
      delivery: true,
      fields: {},
    });
    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: true,
      // @ts-expect-error -- and "false" is refused as "true" is
      delivery: false,
      fields: {},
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

  test('a slug generated from a field that does not exist', () => {
    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      fields: {
        title: { id: 'fld_aaaaaaaa', type: 'text' },
        // @ts-expect-error -- the field is named "title", not "titel"
        slug: { id: 'fld_bbbbbbbb', type: 'slug', from: 'titel' },
      },
    });
  });

  test('an enum default that is not one of its options', () => {
    defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      fields: {
        status: {
          id: 'fld_aaaaaaaa',
          type: 'enum',
          options: [{ value: 'idea' }, { value: 'ready' }],
          // @ts-expect-error -- the option is "idea", not "idae"
          default: 'idae',
        },
      },
    });
  });

  test('an id with the wrong prefix', () => {
    defineCollection({
      schemaVersion: 1,
      // @ts-expect-error -- a collection id starts with "col_"
      id: 'fld_aaaaaaaa',
      name: 'notes',
      labels,
      drafts: false,
      fields: {
        // @ts-expect-error -- a field id starts with "fld_"
        text: { id: 'aaaaaaaa', type: 'text' },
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
