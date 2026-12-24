import type { FieldDescription, FieldDescriptionByType } from '@skelacms/sdk';
import { describe, expect, test } from 'vitest';

import { differencesOf, mergedValues, unchosen } from './merge.ts';

const field = (name: string, type: FieldDescription['type'] = 'text'): FieldDescription => {
  const every = {
    name,
    required: false,
    localized: true,
    private: false,
    hasDefault: false,
    filterable: true,
    sortable: false,
  };
  const byType: FieldDescriptionByType = {
    text: { ...every, type: 'text' },
    slug: { ...every, type: 'slug', from: 'title', maxLength: 200 },
    enum: { ...every, type: 'enum', options: [{ value: 'a' }, { value: 'b' }, { value: 'c' }] },
    date: { ...every, type: 'date' },
    datetime: { ...every, type: 'datetime' },
    integer: { ...every, type: 'integer' },
    decimal: { ...every, type: 'decimal', precision: 6, scale: 2 },
    boolean: { ...every, type: 'boolean' },
    money: { ...every, type: 'money', currencies: [{ code: 'EUR', decimals: 2 }] },
    json: { ...every, type: 'json' },
  };
  return byType[type];
};

const FIELDS = [
  field('title'),
  field('slug', 'slug'),
  field('body'),
  field('status', 'enum'),
  field('publishedOn', 'date'),
];
const BASE = { title: 'Tea', slug: 'tea', body: 'Leaves.', status: 'a', publishedOn: '2026-12-24' };

describe('what changed since a form was loaded (ADR 0135)', () => {
  test('a field nobody changed is not in the list', () => {
    expect(differencesOf(BASE, BASE, BASE, FIELDS)).toEqual([]);
  });

  test("a field only the editor changed is the editor's", () => {
    expect(differencesOf(BASE, BASE, { ...BASE, body: 'Mine.' }, FIELDS)).toEqual([
      { name: 'body', by: 'mine', base: 'Leaves.', theirs: 'Leaves.', mine: 'Mine.' },
    ]);
  });

  test("a field only the other save changed is the other's", () => {
    expect(differencesOf(BASE, { ...BASE, body: 'Theirs.' }, BASE, FIELDS)).toEqual([
      { name: 'body', by: 'theirs', base: 'Leaves.', theirs: 'Theirs.', mine: 'Leaves.' },
    ]);
  });

  test("a field both changed, to different values, is both's", () => {
    expect(
      differencesOf(BASE, { ...BASE, body: 'Theirs.' }, { ...BASE, body: 'Mine.' }, FIELDS),
    ).toEqual([{ name: 'body', by: 'both', base: 'Leaves.', theirs: 'Theirs.', mine: 'Mine.' }]);
  });

  test('a field both changed to the same value is not in the list: there is nothing to choose', () => {
    expect(
      differencesOf(BASE, { ...BASE, body: 'Same.' }, { ...BASE, body: 'Same.' }, FIELDS),
    ).toEqual([]);
  });

  test('emptying a field is a change like any other, on either side', () => {
    expect(differencesOf(BASE, { ...BASE, body: '' }, BASE, FIELDS)[0]?.by).toBe('theirs');
    expect(differencesOf(BASE, BASE, { ...BASE, body: '' }, FIELDS)[0]?.by).toBe('mine');
    expect(differencesOf(BASE, { ...BASE, body: '' }, { ...BASE, body: 'x' }, FIELDS)[0]?.by).toBe(
      'both',
    );
    expect(differencesOf({ ...BASE, body: '' }, BASE, { ...BASE, body: '' }, FIELDS)[0]?.by).toBe(
      'theirs',
    );
  });

  test.each([
    ['text', 'title', 'Coffee', 'Water'],
    ['slug', 'slug', 'coffee', 'water'],
    ['enum', 'status', 'b', 'c'],
    ['date', 'publishedOn', '2026-12-25', '2027-01-01'],
  ])('holds for a field of type %s', (_type, name, theirs, mine) => {
    expect(differencesOf(BASE, { ...BASE, [name]: theirs }, BASE, FIELDS)).toEqual([
      {
        name,
        by: 'theirs',
        base: BASE[name as keyof typeof BASE],
        theirs,
        mine: BASE[name as keyof typeof BASE],
      },
    ]);
    expect(
      differencesOf(BASE, { ...BASE, [name]: theirs }, { ...BASE, [name]: mine }, FIELDS)[0]?.by,
    ).toBe('both');
  });

  test('the list is in the order of the form, and holds no field the form does not have', () => {
    const theirs = { ...BASE, publishedOn: '2027-01-01', title: 'T', ghost: 'x' };
    const mine = { ...BASE, body: 'M', ghost: 'y' };

    expect(differencesOf(BASE, theirs, mine, FIELDS).map(({ name }) => name)).toEqual([
      'title',
      'body',
      'publishedOn',
    ]);
  });

  test('a value missing on one side is the empty text', () => {
    expect(differencesOf({}, { title: 'T' }, {}, [field('title')])).toEqual([
      { name: 'title', by: 'theirs', base: '', theirs: 'T', mine: '' },
    ]);
  });
});

describe('the values after a merge', () => {
  const theirs = { ...BASE, title: 'Their title', body: 'Their body', status: 'b' };
  const mine = { ...BASE, body: 'My body', slug: 'my-tea', status: 'c' };
  const differences = differencesOf(BASE, theirs, mine, FIELDS);

  test('are theirs, with mine where only I changed, and the choice where both did', () => {
    expect(mergedValues(theirs, differences, { body: 'mine', status: 'theirs' })).toEqual({
      title: 'Their title',
      slug: 'my-tea',
      body: 'My body',
      status: 'b',
      publishedOn: '2026-12-24',
    });
    expect(mergedValues(theirs, differences, { body: 'theirs', status: 'mine' })).toMatchObject({
      body: 'Their body',
      status: 'c',
    });
  });

  test('the fields both changed wait for a choice, and nothing is merged without it', () => {
    expect(unchosen(differences, {})).toEqual(['body', 'status']);
    expect(unchosen(differences, { body: 'mine' })).toEqual(['status']);
    expect(unchosen(differences, { body: 'mine', status: 'theirs' })).toEqual([]);
    expect(() => mergedValues(theirs, differences, { body: 'mine' })).toThrow(/status/);
  });

  test('a field named like a member of every object is no choice that was made', () => {
    const fields = [field('constructor'), field('toString')];
    const found = differencesOf(
      { constructor: 'a', toString: 'a' },
      { constructor: 'b', toString: 'b' },
      { constructor: 'c', toString: 'c' },
      fields,
    );

    expect(unchosen(found, {})).toEqual(['constructor', 'toString']);
    expect(() => mergedValues({}, found, {})).toThrow(/constructor/);
  });
});
