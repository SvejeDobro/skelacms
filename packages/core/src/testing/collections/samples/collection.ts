import { defineCollection } from '@skelacms/core';

/**
 * One field of every field type, and nothing else (plan repository, ADR
 * 0154). The test that takes every type of the registry through a write, a
 * read, a filter, a sort, a cursor and a publish runs on this collection:
 * a new field type gets a field here in the pull request that adds it.
 *
 * `articles` stays the readable example; this one is the complete one.
 */
export const samples = defineCollection({
  schemaVersion: 1,
  id: 'col_m67jtviq',
  name: 'samples',
  labels: {
    singular: { en: 'Sample', hr: 'Uzorak' },
    plural: { en: 'Samples', hr: 'Uzorci' },
  },
  drafts: true,
  graphql: { typeName: 'Sample' },
  titleField: 'name',
  // No two samples of one kind on one day. A sample without a kind or
  // without a day is outside the rule (plan repository, ADR 0157).
  unique: [{ fields: ['kind', 'day'] }],
  // What a list of one kind sorted by its count reads.
  indexes: [{ fields: ['kind', 'count'] }],
  fields: {
    name: {
      id: 'fld_znrdikhe',
      type: 'text',
      label: { en: 'Name', hr: 'Ime' },
      required: 'always',
      maxLength: 120,
    },
    code: {
      id: 'fld_u5gevden',
      type: 'slug',
      label: { en: 'Code', hr: 'Kod' },
      from: 'name',
      unique: true,
    },
    kind: {
      id: 'fld_a4jqez3g',
      type: 'enum',
      label: { en: 'Kind', hr: 'Vrsta' },
      index: true,
      options: [
        { value: 'small', label: { en: 'Small', hr: 'Malo' } },
        { value: 'medium', label: { en: 'Medium', hr: 'Srednje' } },
        { value: 'large', label: { en: 'Large', hr: 'Veliko' } },
      ],
    },
    day: {
      id: 'fld_caphf56d',
      type: 'date',
      label: { en: 'Day', hr: 'Dan' },
      index: true,
    },
    // With limits, one of them below zero: PostgreSQL writes such a limit back in another form.
    count: {
      id: 'fld_b26qdnni',
      type: 'integer',
      label: { en: 'Count', hr: 'Broj' },
      min: -10,
      max: 1000,
      index: true,
    },
    // Without limits: the whole range of 32 bits.
    rank: {
      id: 'fld_8pybsq72',
      type: 'integer',
      label: { en: 'Rank', hr: 'Poredak' },
    },
    // An instant with both limits: the database repeats them in a CHECK,
    // one with a fraction of a second and one without (plan repository,
    // ADR 0152, 0160).
    starts: {
      id: 'fld_wgv5mx2s',
      type: 'datetime',
      label: { en: 'Starts', hr: 'Početak' },
      min: '2000-01-01T00:00:00.000Z',
      max: '2099-12-31T23:59:59.999Z',
      index: true,
    },
    // Without limits, and filled by the clock of the database when nobody sends it.
    seen: {
      id: 'fld_9rxy9n55',
      type: 'datetime',
      label: { en: 'Seen', hr: 'Viđeno' },
      defaultFrom: 'now',
    },
    // Three states: yes, no and nobody said.
    done: {
      id: 'fld_zjyje5wm',
      type: 'boolean',
      label: { en: 'Done', hr: 'Gotovo' },
    },
    // With a default: a document nobody answered for says yes.
    active: {
      id: 'fld_n4s5awec',
      type: 'boolean',
      label: { en: 'Active', hr: 'Aktivno' },
      required: true,
      default: true,
    },
  },
});
