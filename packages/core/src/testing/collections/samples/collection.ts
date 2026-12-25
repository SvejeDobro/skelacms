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
    // A decimal with both limits (plan repository, ADR 0150, 0165). The
    // definition writes one with fewer decimals than the column has, and the
    // database prints one below zero in another form than one above it.
    weight: {
      id: 'fld_5bs44hx6',
      type: 'decimal',
      label: { en: 'Weight', hr: 'Težina' },
      precision: 6,
      scale: 2,
      min: '-1.5',
      max: '9999.99',
      index: true,
    },
    // Without limits, and with more digits than a JavaScript number holds.
    ratio: {
      id: 'fld_e6rbukeh',
      type: 'decimal',
      label: { en: 'Ratio', hr: 'Omjer' },
      precision: 38,
      scale: 10,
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
    // Money in one currency, with both limits (plan repository, ADR 0149):
    // amounts in cents. With one currency a list can be sorted by it and an
    // index is allowed (ADR 0168, 0171).
    price: {
      id: 'fld_wavnfaij',
      type: 'money',
      label: { en: 'Price', hr: 'Cijena' },
      currencies: ['EUR'],
      min: '0',
      max: '99999999',
      index: true,
    },
    // Money in currencies of none, two and three decimals: an amount is
    // compared only where the currency is one, and no list is sorted by it.
    fee: {
      id: 'fld_9xbushjf',
      type: 'money',
      label: { en: 'Fee', hr: 'Naknada' },
      currencies: ['EUR', 'JPY', 'BHD'],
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
    // Anything of JSON: an object or a list, held whole and published whole
    // (plan repository, ADR 0151, 0174).
    payload: {
      id: 'fld_nppt2tsb',
      type: 'json',
      label: { en: 'Payload', hr: 'Sadržaj' },
    },
    // Private, so it has no column in "published", and with a limit of its
    // own, small enough for a test to stand on both sides of it.
    internal: {
      id: 'fld_sea4tnfb',
      type: 'json',
      label: { en: 'Internal', hr: 'Interno' },
      private: true,
      maxBytes: 64,
    },
    // Several options at once: a list of them, none twice, in the order it
    // was written (plan repository, ADR 0181). With an index, which for a
    // list is a GIN index (ADR 0182).
    labels: {
      id: 'fld_jkm3irsw',
      type: 'enum',
      label: { en: 'Labels', hr: 'Oznake' },
      multiple: true,
      index: true,
      options: [
        { value: 'new', label: { en: 'New', hr: 'Novo' } },
        { value: 'sale', label: { en: 'Sale', hr: 'Akcija' } },
        { value: 'eco', label: { en: 'Eco', hr: 'Eko' } },
      ],
    },
    // Option values with every character that means something in the text
    // of a PostgreSQL array: a quote, a comma, braces, a backslash, and the
    // word NULL. Each is one element, written and read as it stands.
    marks: {
      id: 'fld_mxkhu94e',
      type: 'enum',
      label: { en: 'Marks', hr: 'Znakovi' },
      multiple: true,
      options: [
        { value: 'say "hi"' },
        { value: 'one,two' },
        { value: '{curly}' },
        { value: 'back\\slash' },
        { value: 'NULL' },
      ],
    },
    // Private, so it has no column in "published", and with a default: a
    // document nobody answered for is to be reviewed.
    flags: {
      id: 'fld_ukzivpkx',
      type: 'enum',
      label: { en: 'Flags', hr: 'Zastavice' },
      multiple: true,
      private: true,
      default: ['review'],
      options: [{ value: 'review' }, { value: 'legal' }, { value: 'urgent' }],
    },
    // One list for each locale: where a translation is shown. The one
    // localized field of the collection, so the collection has a table of
    // locales.
    channels: {
      id: 'fld_ifhvtqsc',
      type: 'enum',
      label: { en: 'Channels', hr: 'Kanali' },
      localized: true,
      multiple: true,
      options: [
        { value: 'web', label: { en: 'Web', hr: 'Web' } },
        { value: 'newsletter', label: { en: 'Newsletter', hr: 'Bilten' } },
        { value: 'print', label: { en: 'Print', hr: 'Tisak' } },
      ],
    },
  },
});
