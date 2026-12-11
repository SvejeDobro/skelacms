import { defineCollection } from '@skelacms/core';

export const events = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaa3',
  name: 'events',
  labels: { singular: { en: 'Event', hr: 'Event (hr)' }, plural: { en: 'Events' } },
  drafts: true,
  fields: {
    title: { id: 'fld_aaaaaaa3', type: 'text', required: 'always', maxLength: 0xc8 },
  },
});
