import { describe, expect, expectTypeOf, test } from 'vitest';

import type { FieldDefinition, FieldType } from '../../schema/field-definition.ts';
import { SCHEMA_PARTS } from '../../schema/field-types/schema-parts.ts';
import type { ReadableType } from '../reads/readable-field.ts';
import type { ReadPart } from '../reads/read-part.ts';
import { READ_PARTS } from '../reads/read-parts.ts';

import type { DataPart } from './data-part.ts';
import { DATA_PARTS, FIELD_READ_PARTS, withDataPart } from './data-parts.ts';
import { dateData } from './date.ts';
import { enumData } from './enum.ts';
import { slugData } from './slug.ts';
import { textData } from './text.ts';

// The registry of the data layer (plan repository, ADR 0146). What must
// not compile is written out, under `@ts-expect-error`: if one of them
// starts to compile, `pnpm typecheck` fails here.

describe('the registry of the data layer', () => {
  test('does not compile without one of the field types', () => {
    const withoutDate = { text: textData, slug: slugData, enum: enumData };
    // @ts-expect-error the part of "date" is missing
    const registry: { readonly [Type in FieldType]: DataPart<Type> } = withoutDate;

    expect(Object.keys(registry)).not.toContain('date');
  });

  test('does not compile with the part of one type under the name of another', () => {
    const swapped = { text: textData, slug: slugData, enum: dateData, date: enumData };
    // @ts-expect-error a part that checks a date is not one that checks an enum
    const registry: { readonly [Type in FieldType]: DataPart<Type> } = swapped;

    expect(registry.enum).toBe(dateData);
  });

  test('a part does not compile without one of its members', () => {
    const { read, ...withoutRead } = dateData;
    // @ts-expect-error "read" is missing
    const part: DataPart<'date'> = withoutRead;

    expect(Object.keys(part)).not.toContain('read');
    expect(read).toBe(dateData.read);
  });

  test('holds the types of the schema layer, in the same order', () => {
    expect(Object.keys(DATA_PARTS)).toEqual(Object.keys(SCHEMA_PARTS));
    expectTypeOf<keyof typeof DATA_PARTS>().toEqualTypeOf<FieldType>();
  });
});

describe('how a query reads a type', () => {
  test('does not compile without a field type or a system type', () => {
    const { time, ...withoutTime } = READ_PARTS;
    const { date, ...withoutDate } = READ_PARTS;
    // @ts-expect-error the part of "time" is missing
    const first: Readonly<Record<ReadableType, ReadPart>> = withoutTime;
    // @ts-expect-error the part of "date" is missing
    const second: Readonly<Record<ReadableType, ReadPart>> = withoutDate;

    expect([Object.keys(first), Object.keys(second)]).toEqual([
      Object.keys(READ_PARTS).filter((type) => type !== 'time'),
      Object.keys(READ_PARTS).filter((type) => type !== 'date'),
    ]);
    expect([time, date]).toEqual([READ_PARTS.time, READ_PARTS.date]);
  });

  test('is the part of the field type, and nothing a registry holds twice', () => {
    for (const type of Object.keys(DATA_PARTS) as FieldType[]) {
      expect(READ_PARTS[type]).toBe(DATA_PARTS[type].read);
      expect(FIELD_READ_PARTS[type]).toBe(DATA_PARTS[type].read);
    }
    expect(Object.keys(READ_PARTS)).toEqual([...Object.keys(DATA_PARTS), 'id', 'time']);
  });
});

describe('the pairing of a field with the part of its type', () => {
  test('hands each field the part of its own type', () => {
    const fields: FieldDefinition[] = [
      { id: 'fld_aaaaaaaa', type: 'text' },
      { id: 'fld_aaaaaaab', type: 'slug', from: 'title' },
      { id: 'fld_aaaaaaac', type: 'enum', options: [{ value: 'a' }] },
      { id: 'fld_aaaaaaad', type: 'date' },
    ];

    expect(fields.map((field) => withDataPart<unknown>(field, (part) => part))).toEqual([
      textData,
      slugData,
      enumData,
      dateData,
    ]);
  });
});
