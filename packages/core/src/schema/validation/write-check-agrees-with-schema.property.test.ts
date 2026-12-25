import { Ajv } from 'ajv';
import fc from 'fast-check';
import { expect, test } from 'vitest';

import { checkWrite } from '../../data/writes/check-write.ts';
import type { CollectionDefinition } from '../collection-definition.ts';
import { writeShapeSchema } from '../document-schema.ts';
import type { FieldDefinition } from '../field-definition.ts';
import { writeDescriptionSchema } from '../write-description-schema.ts';

// The check of the data layer and the JSON Schema that describes a write
// come from one list of rules (plan repository, ADR 0068). This test keeps
// them in step: for everything JSON Schema can express, both accept and
// refuse the same input.
//
// It is the only place that compiles the description. Production code
// compiles the shape alone, which holds no pattern.
//
// Left out, because JSON Schema does not express it and only the data layer
// checks it: the size in bytes, NUL characters and lone surrogates,
// `required`, read-only fields, dates that do not exist or are outside
// their limits, the limits of a decimal, the range and the limits of an
// amount of money, and of a json value everything below its top: the keys
// that are never accepted, the depth, the numbers and the size. The
// generators below stay clear of all of them.

/**
 * Patterns that cannot backtrack. Never a generated one.
 *
 * The last three mean something else without the flag "u": a property of a
 * character, a character outside the Basic Multilingual Plane counted as
 * one, and such a character in a class. Ajv compiles a pattern with "u";
 * if the check ever used other flags, these are the patterns that show it.
 */
const HARMLESS_PATTERNS = [
  '^[a-z]*$',
  '^[A-Z0-9-]+$',
  '^a',
  'b$',
  '^.{0,3}$',
  '^\\p{L}+$',
  '^.$',
  '^[🙂a]+$',
] as const;

const NAMES = ['alpha', 'beta', 'gamma', 'delta'] as const;
const OPTIONS = ['a', 'b', 'idea', 'A', ''] as const;

const field: fc.Arbitrary<Omit<FieldDefinition, 'id'>> = fc.oneof(
  fc
    .record({
      minLength: fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }),
      maxLength: fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }),
      pattern: fc.option(fc.constantFrom(...HARMLESS_PATTERNS), { nil: undefined }),
      localized: fc.boolean(),
    })
    .map(({ minLength, maxLength, pattern, localized }) => ({
      type: 'text' as const,
      localized,
      ...(minLength === undefined ? {} : { minLength }),
      ...(maxLength === undefined ? {} : { maxLength }),
      // As the config validator demands: no pattern without a maxLength.
      ...(pattern === undefined || maxLength === undefined ? {} : { pattern }),
    })),
  // A slug has a limit from 1 to 200 (ADR 0071).
  fc.option(fc.integer({ min: 1, max: 6 }), { nil: undefined }).map((maxLength) => ({
    type: 'slug' as const,
    from: 'alpha',
    ...(maxLength === undefined ? {} : { maxLength }),
  })),
  fc
    .uniqueArray(fc.constantFrom(...OPTIONS), { minLength: 1, maxLength: 4 })
    .map((values) => ({ type: 'enum' as const, options: values.map((value) => ({ value })) })),
  // A list of options (ADR 0181): none twice, at most as many as there are.
  fc.uniqueArray(fc.constantFrom(...OPTIONS), { minLength: 1, maxLength: 4 }).map((values) => ({
    type: 'enum' as const,
    multiple: true as const,
    options: values.map((value) => ({ value })),
  })),
  fc.constant({ type: 'date' as const }),
  fc.constant({ type: 'datetime' as const }),
  fc.constant({ type: 'boolean' as const }),
  // Small columns, so that a short text falls on both sides of the digits
  // they hold. No limits: JSON Schema states none for a string.
  fc
    .integer({ min: 1, max: 4 })
    .chain((precision) => fc.tuple(fc.constant(precision), fc.integer({ min: 0, max: precision })))
    .map(([precision, scale]) => ({ type: 'decimal' as const, precision, scale })),
  // Of a json value the schema states the top: an object or a list.
  fc.constant({ type: 'json' as const }),
  // One currency or several, and no limits: JSON Schema states none.
  fc
    .uniqueArray(fc.constantFrom('EUR', 'JPY', 'BHD'), { minLength: 1, maxLength: 3 })
    .map((currencies) => ({ type: 'money' as const, currencies })),
  // Limits around zero, so that a small number falls on both sides of them.
  fc
    .uniqueArray(fc.integer({ min: -3, max: 3 }), { maxLength: 2 })
    .chain((limits) => fc.tuple(fc.constant(limits), fc.boolean()))
    .map(([[first, second], isUpper]) => ({
      type: 'integer' as const,
      ...(first === undefined
        ? {}
        : second === undefined
          ? isUpper
            ? { max: first }
            : { min: first }
          : { min: Math.min(first, second), max: Math.max(first, second) }),
    })),
);

const collection: fc.Arbitrary<CollectionDefinition> = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...NAMES), field), {
    minLength: 1,
    maxLength: 4,
    selector: ([name]) => name,
  })
  .map((fields) => ({
    schemaVersion: 1 as const,
    id: 'col_aaaaaaaa' as const,
    name: 'notes',
    labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
    drafts: true,
    fields: Object.fromEntries(
      fields.map(([name, definition], index) => [
        name,
        { ...definition, id: `fld_aaaaaaa${'bcde'.charAt(index)}` } as FieldDefinition,
      ]),
    ),
  }));

/** Values chosen to sit on the edges of the patterns and formats above. */
const SAMPLES = [
  ...OPTIONS,
  'abc',
  'ABC-1',
  'a-b',
  'a--b',
  '-a',
  'Ab',
  'čć',
  '🙂🙂',
  '🙂',
  'č',
  'p',
  'pL',
  'a🙂',
  'p{L}',
] as const;

/** Text without NUL and without lone surrogates: what both sides can judge. */
const text = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 8 }).filter((value) => !value.includes('\0')),
  fc.constantFrom(...SAMPLES),
  // Real dates, and strings that are not written as a date at all.
  fc.constantFrom('2026-12-11', '2024-02-29', '1999-01-01', '2026-1-1', '11.12.2026.', '2026'),
  // Real instants, and the forms of a time that are not the one form: an
  // offset, no decimals, six of them, no zone, a small "z", a space.
  fc.constantFrom(
    '2026-12-14T21:30:00.000Z',
    '2024-02-29T23:59:59.999Z',
    '0001-01-01T00:00:00.000Z',
    '2026-12-14T22:30:00.000+01:00',
    '2026-12-14T21:30:00Z',
    '2026-12-14T21:30:00.000000Z',
    '2026-12-14T21:30:00.000',
    '2026-12-14t21:30:00.000z',
    '2026-12-14 21:30:00.000Z',
  ),
  // Decimals with digits on both sides of the point, zeros that change
  // nothing in value and are counted as written, and what is no decimal.
  fc.constantFrom(
    '0',
    '-0',
    '5',
    '12',
    '123',
    '1234',
    '12345',
    '0.5',
    '0.50',
    '0.500',
    '2.5',
    '2.50',
    '2.500',
    '-1.25',
    '12.345',
    '0.0001',
    '0.00001',
    '10.0',
    '00',
    '05',
    '2.',
    '.5',
    '2,5',
    '1e3',
    '+2',
    ' 2',
    '2 ',
    'NaN',
    '٢',
  ),
);

/**
 * What may stand where money is expected: a value, and everything near one.
 * A member missing, a third member, a member of another kind, an amount
 * that is no whole number, and a code no field has. The greatest amount is
 * there; one past it is not, since the schema states no range.
 */
const money = fc.record(
  {
    amount: fc.oneof(
      fc.constantFrom(
        '0',
        '-0',
        '5',
        '2150',
        '-1',
        '9007199254740991',
        '-9007199254740991',
        '05',
        '2.5',
        '2,5',
        '1e3',
        '+2',
        ' 2',
        '',
        '٢',
      ),
      fc.constantFrom(5, null, true),
    ),
    currency: fc.oneof(
      { weight: 4, arbitrary: fc.constantFrom('EUR', 'JPY', 'BHD') },
      { weight: 1, arbitrary: fc.constantFrom('eur', 'XXX', '', 978, null) },
    ),
    // A key the value does not have; the keys that are never accepted
    // are a rule of the data layer and of the body of a request (ADR 0170).
    cents: fc.constant('1'),
  },
  { requiredKeys: [] },
);

const NEVER_KEYS = ['__proto__', 'constructor', 'prototype'] as const;

const value = fc.oneof(
  { weight: 6, arbitrary: text },
  { weight: 3, arbitrary: money },
  { weight: 1, arbitrary: fc.constant(null) },
  {
    weight: 2,
    arbitrary: fc.oneof(
      fc.integer(),
      // Numbers on both sides of the limits of an integer field, numbers
      // that are not whole, and the ends of 32 bits with what lies beyond.
      fc.integer({ min: -5, max: 5 }),
      fc.double(),
      fc.constantFrom(5.5, -0, 2_147_483_647, 2_147_483_648, -2_147_483_648, -2_147_483_649),
      fc.constantFrom('5', '-1', '0', '5.0'),
      fc.boolean(),
      fc.array(fc.string(), { maxLength: 2 }),
      // What a list of options takes and what it refuses: the empty list,
      // which is no value and which the description must not refuse (ADR
      // 0180, 0181), options in any order, one twice, and an element that
      // is no text.
      fc.constant([]),
      fc.array(fc.constantFrom(...OPTIONS), { maxLength: 5 }),
      fc.array(fc.constantFrom<unknown>('a', 'b', 5, null, ['a'], true), { maxLength: 3 }),
      // Without the three keys a json value never has: the schema does not state them.
      fc
        .dictionary(fc.string(), fc.string(), { maxKeys: 2 })
        .filter((object) => NEVER_KEYS.every((key) => !Object.hasOwn(object, key))),
      // What a json field takes and no other does: empty, nested, and mixed.
      fc.constantFrom<unknown>({}, [], [[]], { a: [1, { b: null }], c: true }, [1.5, 'x', null]),
    ),
  },
);

const input = fc.dictionary(
  fc.oneof(
    { weight: 5, arbitrary: fc.constantFrom(...NAMES) },
    { weight: 1, arbitrary: fc.constantFrom('id', '_version', 'constructor', 'toString', 'x') },
  ),
  value,
  { maxKeys: 5 },
);

// "int32" is a word of OpenAPI that says nothing Ajv checks: the range of
// 32 bits is in "minimum" and "maximum", which the description always has.
const ajv = new Ajv({ allErrors: false, formats: { date: true, 'date-time': true, int32: true } });

function accepts(given: CollectionDefinition, sent: unknown): boolean {
  // An update, so that "required" and defaults play no part.
  return checkWrite({
    collection: given,
    operation: 'update',
    locale: 'hr',
    defaultLocale: 'hr',
    input: sent,
  }).ok;
}

// Each of the two property tests builds a definition, compiles its schema
// with Ajv and checks an input, thousands of times: seconds of work, which
// pass the default five when the whole suite runs beside them. The limit is
// theirs alone; the number of runs is what the test is worth.
const PROPERTY_TIMEOUT = 60_000;

test(
  'the check of the data layer and Ajv on the description agree',
  { timeout: PROPERTY_TIMEOUT },
  () => {
    let accepted = 0;
    let refused = 0;
    fc.assert(
      fc.property(collection, input, (given, sent) => {
        const bySchema = ajv.compile(writeDescriptionSchema(given))(sent);
        ajv.removeSchema();
        const byCheck = accepts(given, sent);
        if (byCheck) accepted += 1;
        else refused += 1;
        expect(byCheck).toBe(bySchema);
      }),
      { numRuns: 2000 },
    );
    // Both outcomes were seen: the property did not hold for lack of cases.
    expect(accepted).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
  },
);

test('the empty list is no value to the check, and the description takes it, whether the field is required or not', () => {
  for (const required of [true, false]) {
    const given: CollectionDefinition = {
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
      drafts: true,
      fields: {
        alpha: {
          id: 'fld_aaaaaaab',
          type: 'enum',
          multiple: true,
          required,
          options: [{ value: 'a' }, { value: 'b' }],
        },
      },
    };
    const described = writeDescriptionSchema(given);
    expect(JSON.stringify(described)).not.toContain('minItems');
    const bySchema = ajv.compile(described);
    // As an empty text is for a required text: a draft may lack it (ADR 0069).
    expect(accepts(given, { alpha: [] })).toBe(true);
    expect(bySchema({ alpha: [] })).toBe(true);
    expect(bySchema({ alpha: ['b', 'a'] })).toBe(true);
    expect(bySchema({ alpha: ['a', 'a'] })).toBe(false);
    expect(bySchema({ alpha: ['a', 'b', 'a'] })).toBe(false);
    expect(bySchema({ alpha: 'a' })).toBe(false);
    ajv.removeSchema();
  }
});

test.each(HARMLESS_PATTERNS)(
  'the pattern %s means the same to the check and to Ajv, on every sample',
  (pattern) => {
    // Every pair, not a random choice of them: a pattern compiled with
    // other flags than Ajv's differs on a few values only.
    const given: CollectionDefinition = {
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
      drafts: true,
      fields: { alpha: { id: 'fld_aaaaaaab', type: 'text', maxLength: 6, pattern } },
    };
    const bySchema = ajv.compile(writeDescriptionSchema(given));
    for (const sample of SAMPLES) {
      expect([sample, accepts(given, { alpha: sample })]).toEqual([
        sample,
        bySchema({ alpha: sample }),
      ]);
    }
    ajv.removeSchema();
  },
);

test('what the check accepts has the shape that is run', { timeout: PROPERTY_TIMEOUT }, () => {
  fc.assert(
    fc.property(collection, input, (given, sent) => {
      const hasShape = ajv.compile(writeShapeSchema(given))(sent);
      ajv.removeSchema();
      if (accepts(given, sent)) expect(hasShape).toBe(true);
    }),
    { numRuns: 1000 },
  );
});
