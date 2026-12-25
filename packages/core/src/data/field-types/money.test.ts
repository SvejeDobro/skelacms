import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions, MoneyField } from '../../schema/field-definition.ts';
import { validateCollections } from '../../schema/validation/validate-collections.ts';
import { hashStorageModel } from '../migrations/storage-hash.ts';
import { modelOf, tableOf, withMoney } from '../migrations/testing/storage-fixtures.ts';
import { checkPublish } from '../publishing/check-publish.ts';
import { checkQuery } from '../reads/check-query.ts';
import { describeProject } from '../reads/describe-project.ts';
import { checkWrite } from '../writes/check-write.ts';
import { columnsOf, columnsOfField, fieldValue } from '../writes/written-document.ts';

import { moneyData } from './money.ts';

// Money through the generic code of the core, without a database (plan
// repository, ADR 0149, 0168 to 0171). What the database does with it is
// in money.integration.test.ts.

const EUR: MoneyField = { id: 'fld_priceeur', type: 'money', currencies: ['EUR'] };
const SEVERAL: MoneyField = {
  id: 'fld_feeaaaaa',
  type: 'money',
  currencies: ['EUR', 'JPY', 'BHD'],
};

function collection(fields: FieldDefinitions, more: Partial<CollectionDefinition> = {}) {
  return {
    schemaVersion: 1,
    id: 'col_shpaaaaa',
    name: 'offers',
    labels: { singular: { en: 'Offer' }, plural: { en: 'Offers' } },
    drafts: true,
    fields,
    ...more,
  } satisfies CollectionDefinition;
}

const TITLE = { id: 'fld_nameaaaa', type: 'text', maxLength: 100 } as const;
const offers = collection({ title: TITLE, price: EUR, fee: SEVERAL });

const configProblems = (fields: FieldDefinitions, more: Partial<CollectionDefinition> = {}) =>
  validateCollections([collection(fields, more)], { locales: ['hr', 'en'] }).map(
    (problem) => `${problem.path}: ${problem.code}`,
  );

describe('the definition of a money field (ADR 0149, 0169)', () => {
  test('one currency or several, with limits where the decimals agree, is a valid field', () => {
    expect(
      configProblems({
        price: { ...EUR, min: '0', max: '99999999', index: true },
        fee: SEVERAL,
        // EUR and USD both have two decimals: a limit means one sum in each.
        cost: { id: 'fld_expenses', type: 'money', currencies: ['EUR', 'USD'], min: '-500' },
        tip: { ...EUR, id: 'fld_tipaaaaa', default: { amount: '100', currency: 'EUR' } },
      }),
    ).toEqual([]);
  });

  test.each([
    ['no currency', { currencies: [] }, 'fields.price.currencies: CONFIG_MONEY_WITHOUT_CURRENCIES'],
    [
      'a code that is no currency',
      { currencies: ['EUR', 'EURO'] },
      'fields.price.currencies[1]: CONFIG_UNKNOWN_CURRENCY',
    ],
    [
      'a code in small letters',
      { currencies: ['eur'] },
      'fields.price.currencies[0]: CONFIG_UNKNOWN_CURRENCY',
    ],
    [
      'a name every object has',
      { currencies: ['constructor'] },
      'fields.price.currencies[0]: CONFIG_UNKNOWN_CURRENCY',
    ],
    [
      'a currency twice',
      { currencies: ['EUR', 'EUR'] },
      'fields.price.currencies[1]: CONFIG_DUPLICATE_CURRENCY',
    ],
    ['unique', { unique: true }, 'fields.price.unique: CONFIG_OPTION_NOT_FOR_FIELD_TYPE'],
    [
      'an index over several currencies',
      { currencies: ['EUR', 'USD'], index: true },
      'fields.price.index: CONFIG_OPTION_NOT_FOR_FIELD_TYPE',
    ],
    [
      'a limit where the currencies differ in decimals',
      { currencies: ['EUR', 'JPY'], min: '0' },
      'fields.price.min: CONFIG_MONEY_LIMIT_MIXED_DECIMALS',
    ],
    ['a limit with decimals', { min: '1.50' }, 'fields.price.min: CONFIG_INVALID_LIMIT'],
    [
      'a limit past the range of an amount',
      { max: '9007199254740992' },
      'fields.price.max: CONFIG_INVALID_LIMIT',
    ],
    ['min above max', { min: '10', max: '9' }, 'fields.price.min: CONFIG_MIN_ABOVE_MAX'],
    [
      'a default in another currency',
      { default: { amount: '1', currency: 'USD' } },
      'fields.price.default.currency: CONFIG_INVALID_DEFAULT',
    ],
    [
      'a default that is no amount',
      { default: { amount: '1,5', currency: 'EUR' } },
      'fields.price.default.amount: CONFIG_INVALID_DEFAULT',
    ],
    [
      'a default below the limit',
      { min: '10', default: { amount: '9', currency: 'EUR' } },
      'fields.price.default.amount: CONFIG_INVALID_DEFAULT',
    ],
  ])('%s is refused', (_what, options, problem) => {
    expect(configProblems({ price: { ...EUR, ...options } as MoneyField })).toContain(problem);
  });

  test('a limit as a number is refused by the schema: an amount is never a number', () => {
    const asNumber = { ...EUR, min: 0 } as unknown as MoneyField;
    expect(configProblems({ price: asNumber })).not.toEqual([]);
  });

  test('another field may not have the name of the column of the currency', () => {
    expect(
      configProblems({ price: EUR, price_currency: { id: 'fld_extraaaa', type: 'text' } }),
    ).toContain('fields.price: CONFIG_DUPLICATE_NAME');
  });

  test('money is in no composite unique, and in an index of the collection only with one currency (ADR 0171)', () => {
    const fields = { title: TITLE, price: EUR, fee: SEVERAL };
    expect(configProblems(fields, { unique: [{ fields: ['title', 'price'] }] })).not.toEqual([]);
    expect(configProblems(fields, { indexes: [{ fields: ['title', 'fee'] }] })).not.toEqual([]);
    expect(configProblems(fields, { indexes: [{ fields: ['title', 'price'] }] })).toEqual([]);
  });

  test('a list is sorted by default by money only with one currency', () => {
    const fields = { title: TITLE, price: EUR, fee: SEVERAL };
    const by = (field: string) => ({ defaultSort: [{ field, direction: 'asc' as const }] });
    expect(configProblems(fields, by('price'))).toEqual([]);
    expect(configProblems(fields, by('fee'))).not.toEqual([]);
  });
});

describe('the storage of a money field (ADR 0156, 0171)', () => {
  const without = collection({ title: TITLE });

  test('is the model the migration engine was tested on, hash for hash', () => {
    const built = modelOf(
      collection({
        title: TITLE,
        price: EUR,
        fee: SEVERAL,
        margin: { ...EUR, id: 'fld_marginaa', private: true },
      }),
    );
    const byHand = withMoney(
      modelOf(without),
      without.id,
      { id: EUR.id, name: 'price', currencies: ['EUR'] },
      { id: SEVERAL.id, name: 'fee', currencies: ['EUR', 'JPY', 'BHD'] },
      { id: 'fld_marginaa', name: 'margin', currencies: ['EUR'], isPrivate: true },
    );

    expect(built).toEqual(byHand);
    expect(hashStorageModel(built)).toBe(hashStorageModel(byHand));
  });

  test('a private money field gives "published" neither of its columns, nor a constraint', () => {
    const model = modelOf(collection({ title: TITLE, margin: { ...EUR, private: true } }));
    const names = (schema: string): string[] =>
      tableOf(model, schema, 'offers').columns.map((column) => column.name);

    expect(names('content')).toEqual(expect.arrayContaining(['margin', 'margin_currency']));
    expect(names('published').filter((name) => name.startsWith('margin'))).toEqual([]);
    expect(
      tableOf(model, 'published', 'offers').constraints.filter((constraint) =>
        constraint.name.includes(EUR.id),
      ),
    ).toEqual([]);
  });

  test('the limits of the field narrow the range of the column', () => {
    const model = modelOf(collection({ price: { ...EUR, min: '0', max: '99999999' } }));
    expect(
      tableOf(model, 'content', 'offers')
        .constraints.filter((constraint) => constraint.kind === 'check')
        .map((constraint) => constraint.check)
        .find((check) => check.rule === 'range'),
    ).toEqual({ rule: 'range', column: 'price', min: 0, max: 99_999_999 });
  });
});

function written(input: unknown, operation: 'create' | 'update' = 'create') {
  return checkWrite({ collection: offers, operation, locale: 'hr', defaultLocale: 'hr', input });
}
/** The problems of a write as "path joined by dots: rule". */
function writeProblems(input: unknown): string[] {
  const result = written(input);
  return result.ok
    ? []
    : result.problems.map(
        (problem) => `${(problem.fieldPath ?? ['(no path)']).join('.')}: ${problem.rule}`,
      );
}

describe('a write of money (ADR 0149, 0170)', () => {
  test.each([
    [{ amount: '2150', currency: 'EUR' }],
    [{ amount: '0', currency: 'EUR' }],
    [{ amount: '-2150', currency: 'EUR' }],
    [{ amount: '9007199254740991', currency: 'EUR' }],
    [{ amount: '-9007199254740991', currency: 'EUR' }],
  ])('%j is a value, and is kept as it was sent', (value) => {
    const result = written({ price: value });
    expect(result.ok && Object.fromEntries(result.values)).toEqual({ price: value });
  });

  test('null takes the value away, and a field that is left out is not written', () => {
    const cleared = written({ price: null }, 'update');
    expect(cleared.ok && [...cleared.values]).toEqual([['price', null]]);
    const untouched = written({ title: 'a' }, 'update');
    expect(untouched.ok && [...untouched.values]).toEqual([['title', 'a']]);
  });

  test.each([
    ['a text', '2150 EUR'],
    ['a number', 2150],
    ['true', true],
    ['a list', ['2150', 'EUR']],
    ['a list of one object', [{ amount: '2150', currency: 'EUR' }]],
  ])('%s is of another kind: a problem of the field itself', (_what, value) => {
    expect(writeProblems({ price: value })).toEqual(['price: type']);
  });

  test.each([
    ['no amount', { currency: 'EUR' }, 'price.amount: required'],
    ['no currency', { amount: '2150' }, 'price.currency: required'],
    ['nothing', {}, 'price.amount: required'],
    ['an amount that is a number', { amount: 2150, currency: 'EUR' }, 'price.amount: type'],
    ['an amount that is null', { amount: null, currency: 'EUR' }, 'price.amount: type'],
    ['a currency that is a number', { amount: '2150', currency: 978 }, 'price.currency: type'],
    ['decimals', { amount: '21.50', currency: 'EUR' }, 'price.amount: format'],
    ['a comma', { amount: '21,50', currency: 'EUR' }, 'price.amount: format'],
    ['a zero in front', { amount: '02150', currency: 'EUR' }, 'price.amount: format'],
    ['a plus', { amount: '+2150', currency: 'EUR' }, 'price.amount: format'],
    ['an exponent', { amount: '2e3', currency: 'EUR' }, 'price.amount: format'],
    ['a space', { amount: ' 2150', currency: 'EUR' }, 'price.amount: format'],
    ['other digits', { amount: '٢١٥٠', currency: 'EUR' }, 'price.amount: format'],
    ['the empty text', { amount: '', currency: 'EUR' }, 'price.amount: format'],
    ['one past the range', { amount: '9007199254740992', currency: 'EUR' }, 'price.amount: range'],
    [
      'one past the range, below zero',
      { amount: '-9007199254740992', currency: 'EUR' },
      'price.amount: range',
    ],
    ['a long row of digits', { amount: '9'.repeat(400), currency: 'EUR' }, 'price.amount: range'],
    ['another currency', { amount: '2150', currency: 'USD' }, 'price.currency: option'],
    ['a currency in small letters', { amount: '2150', currency: 'eur' }, 'price.currency: option'],
    ['a name every object has', { amount: '1', currency: 'toString' }, 'price.currency: option'],
    ['a member too many', { amount: '1', currency: 'EUR', unit: 'cent' }, 'price: unknownMember'],
  ])('%s is refused, and the problem says where in the value', (_what, value, problem) => {
    expect(writeProblems({ price: value })).toEqual([problem]);
  });

  test('the limits of the field are held on the amount', () => {
    const limited = collection({ price: { ...EUR, min: '0', max: '1000' } });
    const rules = (amount: string) => {
      const result = checkWrite({
        collection: limited,
        operation: 'create',
        locale: 'hr',
        defaultLocale: 'hr',
        input: { price: { amount, currency: 'EUR' } },
      });
      return result.ok ? [] : result.problems.map((one) => [one.fieldPath, one.rule]);
    };
    expect(rules('0')).toEqual([]);
    expect(rules('1000')).toEqual([]);
    expect(rules('-1')).toEqual([[['price', 'amount'], 'min']]);
    expect(rules('1001')).toEqual([[['price', 'amount'], 'max']]);
    // As numbers, not as text: "999" is below "1000".
    expect(rules('999')).toEqual([]);
  });

  test.each(['__proto__', 'constructor', 'prototype'])(
    'the key "%s" is refused at any depth, with no step of the path that a client wrote',
    (key) => {
      const own = JSON.parse(`{"amount":"1","currency":"EUR","${key}":{}}`) as unknown;
      const deep = JSON.parse(`{"amount":{"a":[{"${key}":1}]},"currency":"EUR"}`) as unknown;
      for (const value of [own, deep]) {
        const result = written({ price: value });
        expect(result.ok ? [] : result.problems).toMatchObject([
          { field: 'price', fieldPath: ['price'], rule: 'forbiddenKey' },
        ]);
        expect(JSON.stringify(result)).not.toContain(key);
      }
    },
  );

  test('no problem repeats what was sent', () => {
    const result = written({ price: { amount: 'tajna-lozinka', currency: 'tajni-kod' } });
    expect(JSON.stringify(result)).not.toContain('tajn');
    const more = written({ price: { amount: '1', currency: 'EUR', 'tajni-kljuc': 1 } });
    expect(JSON.stringify(more)).not.toContain('tajn');
  });

  test('a value nested as deep as a body can be is refused without a deep stack', () => {
    let deep: unknown = 1;
    for (let depth = 0; depth < 50_000; depth += 1) deep = { a: deep };
    expect(writeProblems({ price: { amount: deep, currency: 'EUR' } })).toEqual([
      'price.amount: type',
    ]);
  });
});

describe('the columns of a money field (ADR 0171)', () => {
  test('a value is split into its two columns, and null clears both', () => {
    const value = { amount: '2150', currency: 'EUR' };
    expect(columnsOf(offers, new Map([['price', value]])).main).toEqual({
      price: '2150',
      price_currency: 'EUR',
    });
    expect(columnsOf(offers, new Map([['price', null]])).main).toEqual({
      price: null,
      price_currency: null,
    });
  });

  test('the columns are read as text and stored, and joined to the value', () => {
    expect(columnsOfField('price', EUR)).toEqual([
      {
        column: 'price',
        member: 'amount',
        kind: 'text',
        isJsonText: false,
        isList: false,
        selectedAs: 'asText',
      },
      {
        column: 'price_currency',
        member: 'currency',
        kind: 'text',
        isJsonText: false,
        isList: false,
        selectedAs: 'stored',
      },
    ]);
    expect(fieldValue('price', EUR, { price: '2150', price_currency: 'EUR' })).toEqual({
      amount: '2150',
      currency: 'EUR',
    });
    expect(fieldValue('price', EUR, { price: null, price_currency: null })).toBeNull();
  });

  test('half a value, or an amount that came as a number, is a fault of the program', () => {
    expect(() => fieldValue('price', EUR, { price: '2150', price_currency: null })).toThrow(
      TypeError,
    );
    expect(() => fieldValue('price', EUR, { price: null, price_currency: 'EUR' })).toThrow(
      TypeError,
    );
    expect(() => fieldValue('price', EUR, { price: 2150, price_currency: 'EUR' })).toThrow(
      TypeError,
    );
    expect(() => moneyData.members?.split({ amount: 2150, currency: 'EUR' })).toThrow(TypeError);
  });
});

describe('a publish of money', () => {
  const required = collection({ title: TITLE, price: { ...EUR, required: true, min: '0' } });
  const check = (main: Record<string, string | null>) =>
    checkPublish({
      collection: required,
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      main,
      localized: new Map(),
    }).problems.map((problem) => [problem.fieldPath, problem.rule]);

  test('the value is joined from both columns before it is checked', () => {
    expect(check({ title: 'a', price: '2150', price_currency: 'EUR' })).toEqual([]);
    expect(check({ title: 'a', price: null, price_currency: null })).toEqual([
      [['price'], 'required'],
    ]);
    // What the working state held before a limit was added to the definition.
    expect(check({ title: 'a', price: '-1', price_currency: 'EUR' })).toEqual([
      [['price', 'amount'], 'min'],
    ]);
  });
});

function query(input: unknown) {
  return checkQuery({
    collection: offers,
    perspective: 'working',
    locale: 'hr',
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    input,
  });
}
function queryProblems(input: unknown): string[] {
  const checked = query(input);
  return checked.ok ? [] : checked.problems.map((problem) => `${problem.path}: ${problem.rule}`);
}

describe('a filter by money (ADR 0168)', () => {
  test.each([
    [{ price: { amount: { lt: '1000' } } }],
    [{ price: { amount: { gte: '0', lte: '9007199254740991' } } }],
    [{ price: { amount: { in: ['100', '200'] }, currency: { eq: 'EUR' } } }],
    [{ price: { currency: { in: ['EUR'] } } }],
    [{ price: { null: true } }],
    [{ price: { null: false, amount: { ne: '0' } } }],
    [{ fee: { currency: { ne: 'JPY' } } }],
    [{ fee: { currency: { eq: 'JPY' }, amount: { gt: '5' } } }],
    [{ or: [{ fee: { currency: { eq: 'EUR' }, amount: { lt: '5' } } }, { fee: { null: true } }] }],
  ])('%j is a filter', (filter) => {
    expect(queryProblems({ filter })).toEqual([]);
  });

  test.each([
    [
      'an amount of a field of several currencies, with no currency named',
      { fee: { amount: { lt: '1000' } } },
      'filter.fee.amount: currency',
    ],
    [
      'the same with the currency as a list, which is not one currency',
      { fee: { amount: { lt: '1000' }, currency: { in: ['EUR'] } } },
      'filter.fee.amount: currency',
    ],
    [
      'the same with the currency ruled out, which names none',
      { fee: { amount: { eq: '5' }, currency: { ne: 'EUR' } } },
      'filter.fee.amount: currency',
    ],
    [
      'the currency named in another branch of the filter',
      { and: [{ fee: { amount: { lt: '5' } } }, { fee: { currency: { eq: 'EUR' } } }] },
      'filter.and[0].fee.amount: currency',
    ],
    ['an amount as a number', { price: { amount: { lt: 1000 } } }, 'filter.price.amount.lt: type'],
    [
      'an amount with decimals',
      { price: { amount: { eq: '10.00' } } },
      'filter.price.amount.eq: format',
    ],
    [
      'an amount past the range',
      { price: { amount: { eq: '9007199254740992' } } },
      'filter.price.amount.eq: range',
    ],
    [
      'a currency the field does not have',
      { price: { currency: { eq: 'USD' } } },
      'filter.price.currency.eq: option',
    ],
    [
      'a currency in a list that the field does not have',
      { fee: { currency: { in: ['EUR', 'USD'] } } },
      'filter.fee.currency.in[1]: option',
    ],
    [
      'a whole value under an operator',
      { price: { eq: { amount: '1', currency: 'EUR' } } },
      'filter.price.eq: unknownOperator',
    ],
    [
      'a whole value where the parts stand',
      { price: { amount: '1', currency: 'EUR' } },
      'filter.price.amount: notAnObject',
    ],
    [
      'an operator the amount does not have',
      { price: { amount: { contains: '1' } } },
      'filter.price.amount.contains: unknownOperator',
    ],
    [
      'an order of currencies',
      { price: { currency: { lt: 'EUR' } } },
      'filter.price.currency.lt: unknownOperator',
    ],
    [
      'a part the value does not have',
      { price: { unit: { eq: 'cent' } } },
      'filter.price.unit: unknownOperator',
    ],
    [
      'a name every object has',
      { price: { toString: { eq: '1' } } },
      'filter.price.toString: unknownOperator',
    ],
    ['nothing', { price: {} }, 'filter.price: empty'],
    ['no object', { price: '1000' }, 'filter.price: notAnObject'],
    [
      'a part named as a field',
      { 'price.amount': { lt: '1' } },
      'filter.price.amount: unknownField',
    ],
  ])('%s is refused', (_what, filter, problem) => {
    expect(queryProblems({ filter })).toContain(problem);
  });

  test('the conditions of the parts count against the limit of conditions, each as one', () => {
    const one = { fee: { currency: { eq: 'EUR' }, amount: { gte: '1', lte: '2' }, null: false } };
    // Four conditions each: thirteen of them are past the fifty of ADR 0075.
    expect(queryProblems({ filter: { and: Array.from({ length: 12 }, () => one) } })).toEqual([]);
    expect(
      queryProblems({ filter: { and: Array.from({ length: 13 }, () => one) } }).map(
        (problem) => problem.split(': ')[1],
      ),
    ).toContain('tooManyConditions');
  });

  test('a condition of a part is bound to the column of the part', () => {
    const checked = query({ filter: { fee: { currency: { eq: 'JPY' }, amount: { gt: '5' } } } });
    if (!checked.ok || checked.query.filter?.kind !== 'and') throw new Error('not checked');
    expect(
      checked.query.filter.conditions.map((condition) =>
        condition.kind === 'compare'
          ? [condition.field.name, condition.field.column, condition.field.type, condition.value]
          : condition.kind,
      ),
    ).toEqual([
      ['fee.currency', 'fee_currency', 'currencyPart', 'JPY'],
      ['fee.amount', 'fee', 'amountPart', '5'],
    ]);
  });
});

describe('a sort by money (ADR 0168)', () => {
  test('a field with one currency orders a list by its amount', () => {
    const checked = query({ sort: [{ field: 'price', direction: 'desc' }] });
    expect(
      checked.ok && checked.query.sort.map((key) => [key.field.name, key.field.column]),
    ).toEqual([
      ['price.amount', 'price'],
      ['id', 'id'],
    ]);
  });

  test('a field with several currencies orders none', () => {
    expect(queryProblems({ sort: [{ field: 'fee', direction: 'asc' }] })).toEqual([
      'sort[0].field: notSortable',
    ]);
  });

  test('a part is no field a list is sorted by, and the same field twice is still twice', () => {
    expect(queryProblems({ sort: [{ field: 'price.amount', direction: 'asc' }] })).not.toEqual([]);
    expect(
      queryProblems({
        sort: [
          { field: 'price', direction: 'asc' },
          { field: 'price', direction: 'desc' },
        ],
      }),
    ).not.toEqual([]);
  });
});

describe('what the admin is told of a money field (ADR 0169)', () => {
  test('the currencies with their decimals, in the order of the definition, and the limits', () => {
    const { collections } = describeProject({
      locales: ['hr'],
      defaultLocale: 'hr',
      timeZone: 'Europe/Zagreb',
      collections: [collection({ fee: SEVERAL, price: { ...EUR, min: '0', max: '1000' } })],
    });
    const fields = collections[0]?.fields ?? [];
    expect(fields.find((field) => field.name === 'fee')).toMatchObject({
      type: 'money',
      currencies: [
        { code: 'EUR', decimals: 2 },
        { code: 'JPY', decimals: 0 },
        { code: 'BHD', decimals: 3 },
      ],
      sortable: false,
    });
    expect(fields.find((field) => field.name === 'price')).toMatchObject({
      currencies: [{ code: 'EUR', decimals: 2 }],
      min: '0',
      max: '1000',
      sortable: true,
    });
  });
});
