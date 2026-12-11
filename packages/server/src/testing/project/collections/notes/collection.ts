import { defineCollection } from '@skelacms/core';

export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaa2',
  name: 'notes',
  labels: { singular: { en: 'Note', hr: 'Note (hr)' }, plural: { en: 'Notes' } },
  drafts: true,
  fields: {
    title: { id: 'fld_aaaaaaa2', type: 'text', required: 'always', maxLength: 0xc8 },
  },
});
