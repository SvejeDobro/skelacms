import fc from 'fast-check';

import type { CollectionDefinition } from '../../../schema/collection-definition.ts';
import type { Perspective } from '../../../schema/infer-document.ts';

/**
 * A collection for the tests of reads. It is named "content" and has a
 * field named "content" on purpose: a name is never a schema, and a test
 * that looked for the word would fail here. The field "content" has no
 * `maxLength`, so it is the text a list cannot be sorted by (ADR 0081).
 */
export const content = {
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'content',
  labels: { singular: { en: 'Content' }, plural: { en: 'Content' } },
  drafts: true,
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text', localized: true, maxLength: 200 },
    content: { id: 'fld_aaaaaaac', type: 'text' },
    slug: { id: 'fld_aaaaaaad', type: 'slug', from: 'title', localized: true },
    status: {
      id: 'fld_aaaaaaae',
      type: 'enum',
      options: [
        { value: 'idea', label: { en: 'Idea' } },
        { value: 'ready', label: { en: 'Ready' } },
      ],
    },
    publishedOn: { id: 'fld_aaaaaaaf', type: 'date' },
    internalNote: { id: 'fld_aaaaaaag', type: 'text', private: true, maxLength: 200 },
  },
} as const satisfies CollectionDefinition;

export const AN_ID = '019b0000-0000-7000-8000-000000000001';

const leaves = (perspective: Perspective): Record<string, unknown>[] => [
  { title: { contains: 'ka%va_' } },
  { title: { startsWith: 'content' } },
  { content: { eq: 'content' } },
  { content: { null: true } },
  { slug: { in: ['a', 'b'] } },
  { status: { ne: 'idea' } },
  { publishedOn: { gte: '2026-01-01', lt: '2027-01-01' } },
  { id: { eq: AN_ID } },
  { _createdAt: { lt: '2026-06-01T00:00:00.000Z' } },
  ...(perspective === 'working' ? [{ internalNote: { startsWith: 'content' } }] : []),
];

/** Queries the check accepts in a perspective: filters of every kind, sorts, limits. */
export function acceptableQuery(perspective: Perspective) {
  const filter = fc.letrec<{ filter: Record<string, unknown> }>((tie) => ({
    filter: fc.oneof(
      { maxDepth: 3 },
      fc.constantFrom(...leaves(perspective)),
      fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((list) => ({ and: list })),
      fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((list) => ({ or: list })),
      tie('filter').map((inner) => ({ not: inner })),
    ),
  })).filter;
  // Not "content": it has no maxLength, so a list is not sorted by it (ADR 0081).
  const sortable = ['title', 'slug', 'status', 'publishedOn', '_updatedAt'];
  const sort = fc
    .uniqueArray(fc.constantFrom(...sortable), { maxLength: 3 })
    .chain((fields) =>
      fc.tuple(
        ...fields.map((field) =>
          fc.constantFrom('asc', 'desc').map((direction) => ({ field, direction })),
        ),
      ),
    );
  return fc.record(
    {
      filter,
      sort,
      limit: fc.integer({ min: 1, max: 100 }),
      fallback: fc.boolean(),
    },
    { requiredKeys: [] },
  );
}
