import type { CollectionDefinition } from '../../../schema/collection-definition.ts';

/**
 * A collection for the tests of publishing: required fields of both kinds,
 * localized and not, a unique slug, and a private field in each table.
 */
export const pages = {
  schemaVersion: 1,
  id: 'col_bbbbbbbb',
  name: 'pages',
  labels: { singular: { en: 'Page' }, plural: { en: 'Pages' } },
  drafts: true,
  fields: {
    title: {
      id: 'fld_bbbbbbbc',
      type: 'text',
      localized: true,
      required: 'always',
      maxLength: 200,
    },
    slug: {
      id: 'fld_bbbbbbbd',
      type: 'slug',
      from: 'title',
      localized: true,
      required: true,
      unique: { scope: ['locale'] },
    },
    summary: { id: 'fld_bbbbbbbe', type: 'text', localized: true },
    category: {
      id: 'fld_bbbbbbbf',
      type: 'enum',
      required: true,
      options: [
        { value: 'news', label: { en: 'News' } },
        { value: 'guide', label: { en: 'Guide' } },
      ],
    },
    code: { id: 'fld_bbbbbbbk', type: 'text', unique: true, maxLength: 50 },
    publishedOn: { id: 'fld_bbbbbbbg', type: 'date' },
    internalNote: { id: 'fld_bbbbbbbh', type: 'text', private: true },
    secretTeaser: { id: 'fld_bbbbbbbj', type: 'text', private: true, localized: true },
  },
} as const satisfies CollectionDefinition;
