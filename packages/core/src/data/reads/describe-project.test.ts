import { describe, expect, test } from 'vitest';

import { defineCollection } from '../../schema/collection-definition.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { describeProject } from './describe-project.ts';

// What the admin is told about a project (plan repository, ADR 0128).

const PROJECT = {
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
  collections: [articles],
};

/** A definition that uses every option a field and a collection have today. */
const everything = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaa2222',
  name: 'things',
  labels: { singular: { en: 'Thing' }, plural: { en: 'Things' } },
  drafts: true,
  graphql: { typeName: 'Thing' },
  titleField: 'name',
  defaultSort: [{ field: 'day', direction: 'asc' }],
  fields: {
    name: {
      id: 'fld_aaaa2222',
      type: 'text',
      label: { en: 'Name' },
      description: { en: 'DESCRIPTION-OF-NAME' },
      required: 'always',
      localized: true,
      unique: { scope: ['locale'] },
      minLength: 2,
      maxLength: 100,
      pattern: '^PATTERN-OF-NAME',
      default: 'DEFAULT-OF-NAME',
    },
    code: {
      id: 'fld_bbbb2222',
      type: 'text',
      readOnly: true,
      private: true,
      hasDefault: false,
      multiline: true,
    },
    path: { id: 'fld_cccc2222', type: 'slug', from: 'name', maxLength: 80 },
    kind: {
      id: 'fld_dddd2222',
      type: 'enum',
      options: [{ value: 'a', label: { en: 'A' } }, { value: 'b' }],
      default: 'a',
    },
    day: { id: 'fld_eeee2222', type: 'date', index: true, min: '2020-01-01', max: '2030-01-01' },
  },
});

/** Every member a description may have. A new one is added here on purpose, or the test fails. */
const MEMBERS = {
  project: ['collections', 'defaultLocale', 'locales', 'timeZone'],
  collection: ['defaultSort', 'delivery', 'drafts', 'fields', 'labels', 'name', 'titleField'],
  field: [
    'filterable',
    'from',
    'hasDefault',
    'label',
    'localized',
    'maxLength',
    'multiline',
    'name',
    'options',
    'private',
    'required',
    'sortable',
    'type',
  ],
  option: ['label', 'value'],
};

describe('the description of a project', () => {
  test('of the test collection, member by member', () => {
    expect(describeProject(PROJECT)).toEqual({
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      timeZone: 'Europe/Zagreb',
      collections: [
        {
          name: 'articles',
          labels: {
            singular: { en: 'Article', hr: 'Članak' },
            plural: { en: 'Articles', hr: 'Članci' },
          },
          drafts: true,
          delivery: false,
          titleField: 'title',
          defaultSort: [{ field: 'publishedOn', direction: 'desc' }],
          fields: [
            {
              name: 'title',
              type: 'text',
              label: { en: 'Title', hr: 'Naslov' },
              required: 'always',
              localized: true,
              private: false,
              hasDefault: false,
              maxLength: 200,
              filterable: true,
              sortable: true,
            },
            {
              name: 'slug',
              type: 'slug',
              required: true,
              localized: true,
              private: false,
              hasDefault: false,
              maxLength: 200,
              from: 'title',
              filterable: true,
              sortable: true,
            },
            {
              name: 'body',
              type: 'text',
              label: { en: 'Body', hr: 'Tekst' },
              required: false,
              localized: true,
              private: false,
              hasDefault: false,
              multiline: true,
              filterable: true,
              sortable: false,
            },
            {
              name: 'status',
              type: 'enum',
              label: { en: 'Status', hr: 'Status' },
              required: 'always',
              localized: false,
              private: false,
              hasDefault: true,
              options: [
                { value: 'idea', label: { en: 'Idea', hr: 'Ideja' } },
                { value: 'writing', label: { en: 'Writing', hr: 'U pisanju' } },
                { value: 'ready', label: { en: 'Ready', hr: 'Spremno' } },
              ],
              filterable: true,
              sortable: true,
            },
            {
              name: 'publishedOn',
              type: 'date',
              label: { en: 'Published on', hr: 'Datum objave' },
              required: true,
              localized: false,
              private: false,
              hasDefault: false,
              filterable: true,
              sortable: true,
            },
            {
              name: 'internalNotes',
              type: 'text',
              label: { en: 'Internal notes', hr: 'Interne bilješke' },
              required: false,
              localized: false,
              private: true,
              hasDefault: false,
              maxLength: 200,
              filterable: true,
              sortable: true,
            },
          ],
        },
      ],
    });
  });

  test('has the members on the list and no other, whatever a definition holds', () => {
    const description = describeProject({ ...PROJECT, collections: [everything] });
    const [collection] = description.collections;
    const seen = {
      collection: new Set<string>(),
      field: new Set<string>(),
      option: new Set<string>(),
    };
    for (const key of Object.keys(collection ?? {})) seen.collection.add(key);
    for (const field of collection?.fields ?? []) {
      for (const key of Object.keys(field)) seen.field.add(key);
      for (const option of 'options' in field ? field.options : []) {
        for (const key of Object.keys(option)) seen.option.add(key);
      }
    }

    expect(Object.keys(description).sort()).toEqual(MEMBERS.project);
    expect([...seen.collection].sort()).toEqual(MEMBERS.collection);
    expect([...seen.field].sort()).toEqual(MEMBERS.field);
    expect([...seen.option].sort()).toEqual(MEMBERS.option);
  });

  // ADR 0186: the form of such a collection says that a save is public at once.
  test('says "delivery" of a collection without drafts that is delivered, and of no other', () => {
    const said = (change: object): unknown =>
      describeProject({ ...PROJECT, collections: [{ ...articles, ...change }] }).collections[0]
        ?.delivery;

    expect(said({ drafts: false, delivery: true })).toBe(true);
    expect(said({ drafts: false, delivery: false })).toBe(false);
    expect(said({ drafts: false })).toBe(false);
    expect(said({})).toBe(false);
  });

  test('says that a field has a default, by a literal or from a source, and never the default (ADR 0153)', () => {
    const described = describeProject({
      ...PROJECT,
      collections: [
        {
          ...articles,
          fields: {
            ...articles.fields,
            flag: { id: 'fld_aaaaaaa2', type: 'boolean', default: false },
            token: { id: 'fld_aaaaaaa3', type: 'text', defaultFrom: 'uuid' },
            day: { id: 'fld_aaaaaaa4', type: 'date', defaultFrom: 'now' },
            plain: { id: 'fld_aaaaaaa5', type: 'boolean' },
          },
        },
      ],
    });
    const fields = described.collections[0]?.fields ?? [];
    const hasDefault = (name: string): unknown =>
      fields.find((field) => field.name === name)?.hasDefault;

    // A default of `false` is a default.
    expect(['flag', 'token', 'day', 'plain', 'title'].map(hasDefault)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(fields.find((field) => field.name === 'flag')).toEqual({
      name: 'flag',
      type: 'boolean',
      required: false,
      localized: false,
      private: false,
      hasDefault: true,
      filterable: true,
      sortable: true,
    });
    expect(JSON.stringify(fields)).not.toMatch(/"default|uuid|"now"/);
  });

  test('holds no id, and nothing of a definition that is not on the list', () => {
    const text = JSON.stringify(
      describeProject({ ...PROJECT, collections: [everything, articles] }),
    );

    expect(text).not.toMatch(/col_|fld_/);
    for (const absent of [
      'DESCRIPTION-OF-NAME',
      'PATTERN-OF-NAME',
      'DEFAULT-OF-NAME',
      'schemaVersion',
      'graphql',
      'typeName',
      'index',
      'unique',
      'readOnly',
      'minLength',
      '2020-01-01',
      '2030-01-01',
    ]) {
      expect(text).not.toContain(absent);
    }
  });

  test('a slug has the limit every slug has when it names none, and its own otherwise', () => {
    const [collection] = describeProject({ ...PROJECT, collections: [everything] }).collections;
    const path = collection?.fields.find((field) => field.name === 'path');

    expect(path).toMatchObject({ maxLength: 80, from: 'name' });
  });

  test('is a copy: changing it changes no definition', () => {
    const description = describeProject(PROJECT);
    const labels = description.collections[0]?.labels.singular as Record<string, string>;
    labels['en'] = 'Changed';

    expect(articles.labels.singular).toEqual({ en: 'Article', hr: 'Članak' });
    expect(describeProject(PROJECT).collections[0]?.labels.singular).toEqual({
      en: 'Article',
      hr: 'Članak',
    });
  });
});
