import { defineCollection } from '@skelacms/core';
import { buildSchema as parseSchemaText, printSchema } from 'graphql';
import { expect, test } from 'vitest';

import { schemaAsText } from './schema-as-text.ts';

const articles = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'articles',
  labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
  drafts: true,
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text' },
    notes: { id: 'fld_aaaaaaac', type: 'text', private: true },
  },
});

test('the text of the delivery schema has its queries, and no mutation and no private field', () => {
  const text = schemaAsText('delivery', [articles]);

  expect(text).toContain('articles(');
  expect(text).toContain('articlesById(');
  expect(text).not.toMatch(/Mutation|notes|_version|CreateInput/);
});

test('the text of the admin schema has the mutations and the private field', () => {
  const text = schemaAsText('admin', [articles]);

  for (const name of [
    'type Mutation',
    'createArticles(',
    'updateArticles(',
    'notes',
    '_version: Int!',
  ]) {
    expect(text).toContain(name);
  }
});

test('the text reads back as the same schema', () => {
  for (const api of ['delivery', 'admin'] as const) {
    const text = schemaAsText(api, [articles]);

    expect(`${printSchema(parseSchemaText(text))}\n`).toBe(text);
  }
});
