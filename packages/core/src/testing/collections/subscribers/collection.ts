import { defineCollection } from '@skelacms/core';

/**
 * A collection without drafts (plan repository, ADR 0185): the people a
 * newsletter goes to. A subscriber is not published and not unpublished;
 * what is saved is the document. It has one table, in "content", and
 * nothing in "published": it says no "delivery", so the delivery API does
 * not have it at all.
 *
 * It is here for what only such a collection has: "required: true" that
 * holds on every save, also for a localized field, and a private field in
 * a "unique" of the collection (ADR 0190).
 */
export const subscribers = defineCollection({
  schemaVersion: 1,
  id: 'col_9qs3a9df',
  name: 'subscribers',
  labels: {
    singular: { en: 'Subscriber', hr: 'Pretplatnik' },
    plural: { en: 'Subscribers', hr: 'Pretplatnici' },
  },
  drafts: false,
  graphql: { typeName: 'Subscriber' },
  titleField: 'name',
  fields: {
    name: {
      id: 'fld_vntnd9yh',
      type: 'text',
      label: { en: 'Name', hr: 'Ime' },
      required: 'always',
      maxLength: 100,
    },
    // Private, and half of the "unique" below.
    email: {
      id: 'fld_95i8any7',
      type: 'text',
      label: { en: 'E-mail', hr: 'E-pošta' },
      required: true,
      private: true,
      maxLength: 200,
    },
    list: {
      id: 'fld_2q64e4rc',
      type: 'enum',
      label: { en: 'List', hr: 'Lista' },
      required: true,
      options: [
        { value: 'newsletter', label: { en: 'Newsletter', hr: 'Bilten' } },
        { value: 'press', label: { en: 'Press', hr: 'Mediji' } },
        { value: 'partners', label: { en: 'Partners', hr: 'Partneri' } },
      ],
    },
    // Localized and required: checked in the default locale, on every save.
    greeting: {
      id: 'fld_nhbz27az',
      type: 'text',
      label: { en: 'Greeting', hr: 'Pozdrav' },
      required: true,
      localized: true,
      maxLength: 100,
    },
    note: {
      id: 'fld_6cjvkbns',
      type: 'text',
      label: { en: 'Note', hr: 'Bilješka' },
      multiline: true,
    },
  },
  // One address once on a list. The address is private: allowed here,
  // because the constraint holds in one table only (ADR 0190).
  unique: [{ fields: ['email', 'list'] }],
});
