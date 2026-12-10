import { defineCollection } from '../../collection-definition.ts';

// Small collections for the lockfile tests. The ids are fixed so that the
// expected lockfiles can be written out.

export const LOCALES = ['en'];

const labels = (singular: string, plural: string) => ({
  singular: { en: singular },
  plural: { en: plural },
});

const notesOptions = {
  schemaVersion: 1,
  id: 'col_nnnnnnnn',
  name: 'notes',
  labels: labels('Note', 'Notes'),
  drafts: true,
} as const;

export const notes = defineCollection({
  ...notesOptions,
  fields: {
    title: { id: 'fld_tttttttt', type: 'text' },
    body: { id: 'fld_bbbbbbbb', type: 'text' },
  },
});

/** `notes` with the field "body" renamed to "content". */
export const notesRenamed = defineCollection({
  ...notesOptions,
  fields: {
    title: { id: 'fld_tttttttt', type: 'text' },
    content: { id: 'fld_bbbbbbbb', type: 'text' },
  },
});

/** `notes` without the field "body". */
export const notesWithoutBody = defineCollection({
  ...notesOptions,
  fields: {
    title: { id: 'fld_tttttttt', type: 'text' },
  },
});

export const events = defineCollection({
  schemaVersion: 1,
  id: 'col_eeeeeeee',
  name: 'events',
  labels: labels('Event', 'Events'),
  drafts: false,
  fields: {
    startsOn: { id: 'fld_ssssssss', type: 'date' },
  },
});
