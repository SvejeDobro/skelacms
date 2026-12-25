import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { readableFields, schemaOf } from './readable-fields.ts';

const notes: CollectionDefinition = {
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'notes',
  labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
  drafts: true,
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text', localized: true },
    content: { id: 'fld_aaaaaaac', type: 'text' },
    internalNotes: { id: 'fld_aaaaaaad', type: 'text', private: true },
    secretCode: { id: 'fld_aaaaaaae', type: 'text', private: true, localized: true },
    status: {
      id: 'fld_aaaaaaaf',
      type: 'enum',
      options: [
        { value: 'idea', label: { en: 'Idea' } },
        { value: 'ready', label: { en: 'Ready' } },
      ],
    },
  },
};

describe('the schema of a perspective', () => {
  test('working is content, published is published', () => {
    expect(schemaOf('working')).toBe('content');
    expect(schemaOf('published')).toBe('published');
  });
});

describe('the fields a query may name', () => {
  test('in the working perspective: every field, and id and the two times', () => {
    expect([...readableFields(notes, 'working').keys()].sort()).toEqual([
      '_createdAt',
      '_updatedAt',
      'content',
      'id',
      'internalNotes',
      'secretCode',
      'status',
      'title',
    ]);
  });

  test('in the published perspective a private field is not there, localized or not', () => {
    const fields = readableFields(notes, 'published');
    expect(fields.has('internalNotes')).toBe(false);
    expect(fields.has('secretCode')).toBe(false);
    expect([...fields.keys()].sort()).toEqual([
      '_createdAt',
      // Only here: in working the column can be empty, and no query names it (ADR 0100).
      '_publishedAt',
      '_updatedAt',
      'content',
      'id',
      'status',
      'title',
    ]);
    expect(readableFields(notes, 'working').has('_publishedAt')).toBe(false);
    expect(fields.get('_publishedAt')).toEqual({
      name: '_publishedAt',
      column: '_published_at',
      type: 'time',
      localized: false,
    });
  });

  test('a field carries its column, its type, where it lives and the options of an enum', () => {
    const fields = readableFields(articles, 'working');
    expect(fields.get('publishedOn')).toEqual({
      name: 'publishedOn',
      column: 'published_on',
      type: 'date',
      localized: false,
    });
    expect(fields.get('title')).toMatchObject({ column: 'title', type: 'text', localized: true });
    expect(fields.get('status')?.options).toContain('idea');
    expect(fields.get('_createdAt')).toEqual({
      name: '_createdAt',
      column: '_created_at',
      type: 'time',
      localized: false,
    });
  });

  test('columns that are not fields of the API are not on the list', () => {
    const fields = readableFields(articles, 'published');
    for (const name of ['_version', '_created_by', '_locale', '_document_id', '_published_at']) {
      expect(fields.has(name), name).toBe(false);
    }
  });

  test('a name every object has names no field', () => {
    const fields = readableFields(notes, 'working');
    for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect(fields.get(name), name).toBeUndefined();
    }
  });

  // ADR 0185: the list comes from the storage model of the perspective,
  // and such a collection has nothing in "published".
  test('a collection without drafts: every field in working, and no field at all in published', () => {
    const settled = { ...notes, drafts: false };
    expect([...readableFields(settled, 'working').keys()].sort()).toEqual(
      [...readableFields(notes, 'working').keys()].sort(),
    );
    expect([...readableFields(settled, 'published').keys()]).toEqual([]);
  });

  // ADR 0186, 0187: one that is delivered has views in "published", and
  // the list reads their columns as it reads those of a table.
  test('a collection without drafts that is delivered: in published its public fields, the id and the two times', () => {
    const delivered: CollectionDefinition = { ...notes, drafts: false, delivery: true };
    const fields = readableFields(delivered, 'published');

    expect([...fields.keys()].sort()).toEqual([
      '_createdAt',
      '_updatedAt',
      'content',
      'id',
      'status',
      'title',
    ]);
    // No publish, so no time of one; and no private field, localized or not.
    for (const name of ['_publishedAt', '_version', 'internalNotes', 'secretCode']) {
      expect(fields.get(name), name).toBeUndefined();
    }
    expect(fields.get('title')).toMatchObject({ column: 'title', localized: true });
    expect(fields.get('content')).toMatchObject({ column: 'content', localized: false });
    expect(fields.get('_createdAt')).toEqual({
      name: '_createdAt',
      column: '_created_at',
      type: 'time',
      localized: false,
    });
    // The working perspective is what it is without the option.
    expect([...readableFields(delivered, 'working').keys()].sort()).toEqual(
      [...readableFields(notes, 'working').keys()].sort(),
    );
  });

  test('"delivery: false" is no delivery: no field at all in published', () => {
    const kept: CollectionDefinition = { ...notes, drafts: false, delivery: false };
    expect([...readableFields(kept, 'published').keys()]).toEqual([]);
  });

  test('a delivered collection whose localized fields are all private has no localized field in published', () => {
    const delivered: CollectionDefinition = {
      ...notes,
      drafts: false,
      delivery: true,
      fields: Object.fromEntries(Object.entries(notes.fields).filter(([name]) => name !== 'title')),
    };
    const fields = [...readableFields(delivered, 'published').values()];
    expect(fields.map((field) => field.name).sort()).toEqual([
      '_createdAt',
      '_updatedAt',
      'content',
      'id',
      'status',
    ]);
    expect(fields.some((field) => field.localized)).toBe(false);
  });

  test('a collection the migration engine has no tables for cannot be read', () => {
    expect(() => readableFields({ ...notes, branchable: true }, 'working')).toThrow(
      expect.objectContaining({ code: 'DB_MIGRATION_NOT_SUPPORTED' }) as Error,
    );
  });
});
