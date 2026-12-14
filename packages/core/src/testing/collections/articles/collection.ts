import { defineCollection } from '@skelacms/core';

/**
 * The collection the vertical prototype is built around
 * (plan repository, docs/prototype.md). Tests in every layer use it.
 *
 * It has no "search" yet: the migration engine refuses what it cannot
 * migrate, and search arrives with the pull request that builds it.
 */
export const articles = defineCollection({
  schemaVersion: 1,
  id: 'col_7d5ycgx6',
  name: 'articles',
  labels: {
    singular: { en: 'Article', hr: 'Članak' },
    plural: { en: 'Articles', hr: 'Članci' },
  },
  drafts: true,
  // Without it the type of one article would be "Articles" (ADR 0119).
  graphql: { typeName: 'Article' },
  titleField: 'title',
  defaultSort: [{ field: 'publishedOn', direction: 'desc' }],
  fields: {
    title: {
      id: 'fld_r5fm3mt5',
      type: 'text',
      label: { en: 'Title', hr: 'Naslov' },
      required: 'always',
      localized: true,
      maxLength: 200,
    },
    slug: {
      id: 'fld_tifuuzpi',
      type: 'slug',
      from: 'title',
      required: true,
      localized: true,
      unique: { scope: ['locale'] },
    },
    body: {
      id: 'fld_njp57ye3',
      type: 'text',
      label: { en: 'Body', hr: 'Tekst' },
      localized: true,
      multiline: true,
    },
    status: {
      id: 'fld_5jgkfims',
      type: 'enum',
      label: { en: 'Status', hr: 'Status' },
      required: 'always',
      default: 'idea',
      index: true,
      options: [
        { value: 'idea', label: { en: 'Idea', hr: 'Ideja' } },
        { value: 'writing', label: { en: 'Writing', hr: 'U pisanju' } },
        { value: 'ready', label: { en: 'Ready', hr: 'Spremno' } },
      ],
    },
    publishedOn: {
      id: 'fld_y93kweyg',
      type: 'date',
      label: { en: 'Published on', hr: 'Datum objave' },
      required: true,
      index: true,
    },
    // Private: for the editors only. It is in no table of "published", and
    // the delivery API can neither show it nor filter or sort by it.
    internalNotes: {
      id: 'fld_dfbki4zr',
      type: 'text',
      label: { en: 'Internal notes', hr: 'Interne bilješke' },
      private: true,
      maxLength: 200,
    },
  },
});
