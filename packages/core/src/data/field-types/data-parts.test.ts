import { describe, expect, expectTypeOf, test } from 'vitest';

import type { FieldDefinition, FieldType } from '../../schema/field-definition.ts';
import { SCHEMA_PARTS, withSchemaPart } from '../../schema/field-types/schema-parts.ts';
import { samples } from '../../testing/collections/samples/collection.ts';
import { readableFields } from '../reads/readable-fields.ts';
import { MAX_LIST_ITEMS } from '../value-kind.ts';
import { kindOfValue } from '../writes/check-write.ts';
import type { ListType, ReadableType } from '../reads/readable-field.ts';
import type { AnyReadPart } from '../reads/read-part.ts';
import { READ_PARTS } from '../reads/read-parts.ts';

import type { DataPart } from './data-part.ts';
import {
  DATA_PARTS,
  FIELD_READ_PARTS,
  LIST_READ_PARTS,
  PART_READ_PARTS,
  withDataPart,
} from './data-parts.ts';
import { dateData } from './date.ts';
import { enumData } from './enum.ts';
import { integerData } from './integer.ts';
import { slugData } from './slug.ts';
import { textData } from './text.ts';

const readableOf = (name: string) => {
  const field = readableFields(samples, 'working').get(name);
  if (field === undefined) throw new Error(`"${name}" is no field a query reads.`);
  return field;
};

// The registry of the data layer (plan repository, ADR 0146). What must
// not compile is written out, under `@ts-expect-error`: if one of them
// starts to compile, `pnpm typecheck` fails here.

describe('the registry of the data layer', () => {
  test('does not compile without one of the field types', () => {
    const withoutDate = { text: textData, slug: slugData, enum: enumData, integer: integerData };
    // @ts-expect-error the part of "date" is missing
    const registry: { readonly [Type in FieldType]: DataPart<Type> } = withoutDate;

    expect(Object.keys(registry)).not.toContain('date');
  });

  test('does not compile with the part of one type under the name of another', () => {
    const swapped = {
      text: textData,
      slug: slugData,
      enum: dateData,
      date: enumData,
      integer: integerData,
    };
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
    const first: Readonly<Record<ReadableType, AnyReadPart>> = withoutTime;
    // @ts-expect-error the part of "date" is missing
    const second: Readonly<Record<ReadableType, AnyReadPart>> = withoutDate;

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
    // Then the parts of a value of several columns (ADR 0168), then the system types.
    expect(Object.keys(READ_PARTS)).toEqual([
      ...Object.keys(DATA_PARTS),
      ...Object.keys(PART_READ_PARTS),
      // Then the types of list a field may hold (ADR 0182).
      ...Object.keys(LIST_READ_PARTS),
      'id',
      'time',
    ]);
  });
});

describe('the kind of a value (ADR 0154)', () => {
  test('a type says its kind once: the part that reads and the shape that is run say the same', () => {
    const jsonType = {
      text: ['string'],
      number: ['number'],
      boolean: ['boolean'],
      object: ['object'],
      json: ['object', 'array'],
      list: ['array'],
    } as const;
    for (const type of Object.keys(DATA_PARTS) as FieldType[]) {
      expect(DATA_PARTS[type].read.kind, type).toBe(DATA_PARTS[type].kind);
    }
    // The shape is of a field: one type has two, of one option and of a
    // list of them (ADR 0181). Every field of the collection that has one
    // of every type, and of both shapes.
    const seen = new Set<string>();
    for (const [name, field] of Object.entries(samples.fields)) {
      const kind = kindOfValue(field);
      seen.add(`${field.type}: ${kind}`);
      expect(
        withSchemaPart(field, (part, one) => part.shape(part.rules(one))),
        name,
      ).toEqual({ type: [...jsonType[kind], 'null'] });
    }
    expect([...seen].sort()).toEqual(
      [
        ...(Object.keys(DATA_PARTS) as FieldType[]).map(
          (type) => `${type}: ${DATA_PARTS[type].kind}`,
        ),
        'enum: list',
      ].sort(),
    );
  });

  test('a list is read by a type of its own, whose values are of the kind of an element', () => {
    for (const [name, field] of Object.entries(samples.fields)) {
      const list = withDataPart<{ readAs: ListType; most: number } | undefined>(
        field,
        (part, one) => {
          const said = part.listOf(one);
          return said === undefined ? undefined : { readAs: said.readAs, most: said.most };
        },
      );
      if (list === undefined) continue;
      const read = LIST_READ_PARTS[list.readAs];
      expect(read.isList, name).toBe(true);
      expect(read.kind, name).toBe(DATA_PARTS[field.type].kind);
      expect(read.isSortable(readableOf(name)), name).toBe(false);
      expect(read.operators, name).toEqual(['has', 'hasAny', 'hasAll', 'null']);
      expect(list.most, name).toBeLessThanOrEqual(MAX_LIST_ITEMS);
    }
    // And no part of a type that holds one value says it holds a list.
    for (const part of [...Object.values(FIELD_READ_PARTS), ...Object.values(PART_READ_PARTS)]) {
      expect(part.isList).toBe(false);
    }
  });

  test('a part is handed a value of its kind only: the part of another kind does not compile', () => {
    // @ts-expect-error a part that checks a number is not one that checks text
    const asText: DataPart<'date'>['checkWrite'] = integerData.checkWrite;
    // @ts-expect-error the kind of a date is text
    const kind: DataPart<'date'>['kind'] = integerData.kind;

    expect(asText).toBe(integerData.checkWrite);
    expect(kind).toBe('number');
    expect(READ_PARTS.id.kind).toBe('text');
    expect(READ_PARTS.time.kind).toBe('text');
  });
});

describe('the pairing of a field with the part of its type', () => {
  test('hands each field the part of its own type', () => {
    const fields: FieldDefinition[] = [
      { id: 'fld_aaaaaaaa', type: 'text' },
      { id: 'fld_aaaaaaab', type: 'slug', from: 'title' },
      { id: 'fld_aaaaaaac', type: 'enum', options: [{ value: 'a' }] },
      { id: 'fld_aaaaaaad', type: 'date' },
      { id: 'fld_aaaaaaae', type: 'integer' },
    ];

    expect(fields.map((field) => withDataPart<unknown>(field, (part) => part))).toEqual([
      textData,
      slugData,
      enumData,
      dateData,
      integerData,
    ]);
  });
});
