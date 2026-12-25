import { defineCollection } from '@skelacms/core';

/**
 * A collection without drafts that is delivered (plan repository, ADR
 * 0186): the shops of a chain, as a store locator reads them. **A save is
 * public at once.** There is no publish between the admin and a reader:
 * the delivery API reads the saved row, through a view of "published"
 * that returns the columns of the fields that are not private (ADR 0187).
 *
 * It is here for what only such a collection has: a private field and a
 * private localized field that no view returns, and a localized field
 * that the view of locales does return. A row of a locale that holds
 * nothing but the private one is, to a reader, no row at all.
 *
 * Its twin is "subscribers", which has no drafts either and says no
 * "delivery": the delivery API does not have it.
 */
export const stores = defineCollection({
  schemaVersion: 1,
  id: 'col_tpykf9ig',
  name: 'stores',
  labels: {
    singular: { en: 'Store', hr: 'Trgovina' },
    plural: { en: 'Stores', hr: 'Trgovine' },
  },
  drafts: false,
  delivery: true,
  graphql: { typeName: 'Store' },
  titleField: 'name',
  fields: {
    name: {
      id: 'fld_4rwefeir',
      type: 'text',
      label: { en: 'Name', hr: 'Naziv' },
      required: 'always',
      maxLength: 100,
    },
    city: {
      id: 'fld_jj6th42q',
      type: 'text',
      label: { en: 'City', hr: 'Grad' },
      maxLength: 100,
    },
    // Localized and public: the view of locales returns it.
    hours: {
      id: 'fld_87c7pg92',
      type: 'text',
      label: { en: 'Opening hours', hr: 'Radno vrijeme' },
      localized: true,
      maxLength: 200,
    },
    // Private: no view returns it, and no reader can name it.
    contact: {
      id: 'fld_5tgzptt3',
      type: 'text',
      label: { en: 'Contact of the manager', hr: 'Kontakt voditelja' },
      private: true,
      maxLength: 200,
    },
    // Private and localized: a row of a locale may hold nothing but this.
    briefing: {
      id: 'fld_3jgm75g3',
      type: 'text',
      label: { en: 'Briefing for the staff', hr: 'Upute za osoblje' },
      localized: true,
      private: true,
      multiline: true,
    },
  },
});
