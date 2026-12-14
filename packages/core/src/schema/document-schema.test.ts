import { describe, expect, test } from 'vitest';

import { articles } from '../testing/collections/articles/collection.ts';
import type { CollectionDefinition } from './collection-definition.ts';
import { writeShapeSchema } from './document-schema.ts';
import { fieldRules } from './writable-fields.ts';
import { writeDescriptionSchema } from './write-description-schema.ts';

const notes: CollectionDefinition = {
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'notes',
  labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
  drafts: true,
  fields: {
    code: { id: 'fld_aaaaaaab', type: 'text', minLength: 2, maxLength: 10, pattern: '^[A-Z]+$' },
    path: { id: 'fld_aaaaaaac', type: 'slug', from: 'code', maxLength: 50 },
    kind: { id: 'fld_aaaaaaad', type: 'enum', options: [{ value: 'a' }, { value: 'b' }] },
    day: { id: 'fld_aaaaaaae', type: 'date', min: '2026-01-01' },
    stamp: { id: 'fld_aaaaaaaf', type: 'text', readOnly: true },
  },
};

/** Every key used anywhere in a schema. */
function keywords(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap(keywords);
  if (typeof schema !== 'object' || schema === null) return [];
  return Object.entries(schema).flatMap(([key, value]) => [key, ...keywords(value)]);
}

describe('the shape, which is the schema that is run', () => {
  test.each([
    ['articles', articles],
    ['a collection with a pattern', notes],
  ])('holds no pattern and no other rule of a value: %s', (_name, collection) => {
    const used = new Set(keywords(writeShapeSchema(collection)));
    for (const name of Object.keys(collection.fields)) used.delete(name);
    expect([...used].sort()).toEqual(['additionalProperties', 'properties', 'type']);
    expect(JSON.stringify(writeShapeSchema(collection))).not.toContain('pattern');
  });

  test('names the writable fields and refuses every other key', () => {
    expect(writeShapeSchema(notes)).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        code: { type: ['string', 'null'] },
        path: { type: ['string', 'null'] },
        kind: { type: ['string', 'null'] },
        day: { type: ['string', 'null'] },
      },
    });
  });
});

describe('the description, which is documentation', () => {
  test('carries the rules JSON Schema can express', () => {
    expect(writeDescriptionSchema(notes)).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        // An empty text is taken as null (ADR 0097), so the description lets it past the rules.
        code: {
          anyOf: [
            { const: '' },
            { type: ['string', 'null'], minLength: 2, maxLength: 10, pattern: '^[A-Z]+$' },
          ],
        },
        path: {
          type: ['string', 'null'],
          maxLength: 50,
          pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
        },
        kind: { enum: ['a', 'b', null] },
        day: { type: ['string', 'null'], format: 'date', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
      },
    });
  });
});

describe('the rules of a field', () => {
  test('a pattern without a maxLength that bounds it is a fault, never dropped without a word', () => {
    const text = { id: 'fld_aaaaaaab', type: 'text', pattern: '^(a+)+$' } as const;
    const fault = expect.objectContaining({ code: 'CONFIG_PATTERN_WITHOUT_MAX_LENGTH' }) as unknown;
    expect(() => fieldRules(text)).toThrow(fault);
    expect(() => fieldRules({ ...text, maxLength: 1001 })).toThrow(fault);
    expect(() => writeShapeSchema({ ...notes, fields: { code: text } })).toThrow(fault);
    expect(() => writeDescriptionSchema({ ...notes, fields: { code: text } })).toThrow(fault);
    expect(fieldRules({ ...text, maxLength: 1000 })).toEqual({
      type: 'text',
      maxLength: 1000,
      pattern: '^(a+)+$',
    });
  });
});
