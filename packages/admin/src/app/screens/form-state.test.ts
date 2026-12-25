import type { CollectionDescription, EveryFieldDescription, FieldDescription } from '@skelacms/sdk';
import { describe, expect, test } from 'vitest';

import {
  changesOf,
  emptyRequired,
  notSendable,
  sentOf,
  isRequiredElsewhere,
  sortProblems,
  valuesOf,
} from './form-state.ts';

const field = (
  name: string,
  more: Partial<EveryFieldDescription> = {},
): FieldDescription & { readonly type: 'text' } => ({
  name,
  type: 'text',
  required: false,
  localized: true,
  private: false,
  hasDefault: false,
  filterable: true,
  sortable: false,
  ...more,
});

const FIELDS = [
  field('title', { required: 'always' }),
  field('body'),
  field('publishedOn', { required: true }),
];
const collection = (drafts: boolean): CollectionDescription => ({
  name: 'articles',
  labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
  drafts,
  delivery: false,
  fields: FIELDS,
});

describe('the values of a form', () => {
  test('are the texts of the document, and the empty text where it has none', () => {
    const document = {
      id: 'a',
      _version: 1,
      _createdAt: '',
      _updatedAt: '',
      title: 'Tea',
      body: null,
    };

    expect(valuesOf(document, FIELDS)).toEqual({ title: 'Tea', body: '', publishedOn: '' });
    expect(valuesOf(undefined, FIELDS)).toEqual({ title: '', body: '', publishedOn: '' });
  });

  test('hold no system field and nothing the form has no field for', () => {
    const document = {
      id: 'a',
      _version: 1,
      _createdAt: '',
      _updatedAt: '',
      secret: 'x',
      title: 'T',
    };

    expect(Object.keys(valuesOf(document, FIELDS))).toEqual(['title', 'body', 'publishedOn']);
  });
});

describe('a field that holds a number (ADR 0154)', () => {
  const count: FieldDescription = { ...field('count'), type: 'integer' };
  const fields = [field('title'), count];
  const document = { id: 'a', _version: 1, _createdAt: '', _updatedAt: '', title: 'Tea', count: 0 };

  test('is in the form as the text of its number, and zero is a value', () => {
    expect(valuesOf(document, fields)).toEqual({ title: 'Tea', count: '0' });
    expect(valuesOf({ ...document, count: null }, fields)).toEqual({ title: 'Tea', count: '' });
  });

  test('is sent as a number, the empty field as null, and a text as the text it is', () => {
    const base = valuesOf(document, fields);
    expect(sentOf(changesOf(base, { title: '5', count: '12' }), fields)).toEqual({
      title: '5',
      count: 12,
    });
    expect(sentOf(changesOf(base, { ...base, count: '' }), fields)).toEqual({ count: null });
    expect(sentOf(changesOf(base, base), fields)).toEqual({});
  });

  test('what is no whole number is sent as it was typed, for the server to refuse', () => {
    const base = valuesOf(document, fields);
    expect(sentOf(changesOf(base, { ...base, count: '1,5' }), fields)).toEqual({ count: '1,5' });
  });
});

describe('what a save sends (ADR 0058, 0097)', () => {
  const base = { title: 'Tea', body: 'Green', publishedOn: '' };

  test('is only what changed: a field left out stays as it is', () => {
    expect(changesOf(base, { ...base, body: 'Black' })).toEqual({ body: 'Black' });
    expect(changesOf(base, base)).toEqual({});
  });

  test('an emptied field is sent as null, never as the empty text', () => {
    expect(changesOf(base, { ...base, body: '' })).toEqual({ body: null });
  });

  test('a field that was empty and is empty is not sent', () => {
    expect(changesOf(base, { ...base, title: 'Tea 2' })).not.toHaveProperty('publishedOn');
  });
});

describe('the one thing the browser stops a save for (ADR 0136)', () => {
  const empty = { title: '', body: '', publishedOn: '' };

  test('is an empty field the server requires on every save, in the default locale', () => {
    expect(emptyRequired(collection(true), empty, 'hr', 'hr', 'update')).toEqual(['title']);
  });

  test('in another locale nothing is stopped: there the field may be empty', () => {
    expect(emptyRequired(collection(true), empty, 'en', 'hr', 'update')).toEqual([]);
  });

  test('a field required for publishing is not stopped in a collection with drafts, and is in one without', () => {
    expect(emptyRequired(collection(false), empty, 'hr', 'hr', 'update')).toEqual([
      'title',
      'publishedOn',
    ]);
  });

  test('a new document is stopped the same way, where the server will not fill the field (ADR 0153)', () => {
    expect(emptyRequired(collection(true), empty, 'hr', 'hr', 'create')).toEqual(['title']);
  });

  test('a new document is not stopped for a field with a default: the server fills it', () => {
    const withDefault: CollectionDescription = {
      ...collection(true),
      fields: [field('title', { required: 'always', hasDefault: true })],
    };
    expect(emptyRequired(withDefault, empty, 'hr', 'hr', 'create')).toEqual([]);
    // On an update nothing is filled in: an emptied field is stopped.
    expect(emptyRequired(withDefault, empty, 'hr', 'hr', 'update')).toEqual(['title']);
  });

  test('a new document is not stopped for a slug: the server generates it from its source', () => {
    const withSlug: CollectionDescription = {
      ...collection(true),
      fields: [
        { ...field('slug', { required: 'always' }), type: 'slug', from: 'title', maxLength: 200 },
      ],
    };
    expect(emptyRequired(withSlug, { slug: '' }, 'hr', 'hr', 'create')).toEqual([]);
    expect(emptyRequired(withSlug, { slug: '' }, 'hr', 'hr', 'update')).toEqual(['slug']);
  });

  test('a field with a value is not stopped', () => {
    expect(
      emptyRequired(collection(true), { ...empty, title: 'Tea' }, 'hr', 'hr', 'update'),
    ).toEqual([]);
  });
});

describe('the problems of a refused save (ADR 0136)', () => {
  test('go to their fields, and everything else to the top: none is dropped', () => {
    const problems = [
      { field: 'title', locale: 'hr', rule: 'maxLength', message: 'a' },
      { field: 'title', locale: 'hr', rule: 'invalidText', message: 'b' },
      { field: 'publishedOn', rule: 'format', message: 'c' },
      { field: 'title', locale: 'en', rule: 'maxLength', message: 'd' },
      { field: 'hidden', rule: 'unknownField', message: 'e' },
      { rule: 'notAnObject', message: 'f' },
      { path: 'headers.if-match', rule: 'version', message: 'g' },
    ];

    const sorted = sortProblems(problems, FIELDS, 'hr');

    expect(sorted.byField.get('title')?.map((problem) => problem.message)).toEqual(['a', 'b']);
    expect(sorted.byField.get('publishedOn')?.map((problem) => problem.message)).toEqual(['c']);
    expect(sorted.elsewhere.map((problem) => problem.message)).toEqual(['d', 'e', 'f', 'g']);
    const total = [...sorted.byField.values()].flat().length + sorted.elsewhere.length;
    expect(total).toBe(problems.length);
  });

  test('a value that is required in another locale stays at its field; of a field the form does not show it goes to the top (ADR 0191)', () => {
    const problems = [
      { field: 'title', locale: 'hr', rule: 'required', message: 'a' },
      { field: 'hidden', locale: 'hr', rule: 'required', message: 'b' },
      { field: 'title', locale: 'hr', rule: 'maxLength', message: 'c' },
    ];

    const sorted = sortProblems(problems, FIELDS, 'en', true);

    expect(sorted.byField.get('title')?.map((problem) => problem.message)).toEqual(['a']);
    expect(sorted.elsewhere.map((problem) => problem.message)).toEqual(['b', 'c']);
    // Only in the answer to a save: a refused publish lists every locale at the top.
    expect(sortProblems(problems, FIELDS, 'en').elsewhere).toHaveLength(3);
    expect(problems.map((problem) => isRequiredElsewhere(problem, 'en'))).toEqual([
      true,
      true,
      false,
    ]);
    // In the locale of the problem it is a problem like any other.
    expect(problems.map((problem) => isRequiredElsewhere(problem, 'hr'))).toEqual([
      false,
      false,
      false,
    ]);
    expect(isRequiredElsewhere({ field: 'status', rule: 'required', message: 'd' }, 'en')).toBe(
      false,
    );
  });
});

describe('what a save is stopped for before it is sent, by what was typed (ADR 0166)', () => {
  const weight: FieldDescription = {
    name: 'weight',
    type: 'decimal',
    required: false,
    localized: false,
    private: false,
    hasDefault: false,
    filterable: true,
    sortable: true,
    precision: 6,
    scale: 2,
  };
  const fields = [field('title'), weight];

  test('a changed value that is no value of its field, where the part of its type says so', () => {
    // The form holds the text the API would be sent: with the other sign
    // typed, that is a text with a comma, which is no decimal.
    expect(notSendable({ weight: '2,5' }, fields)).toEqual([
      { field: 'weight', rule: 'formatDecimal', at: [] },
    ]);
    expect(notSendable({ weight: '1,234.5' }, fields)).toEqual([
      { field: 'weight', rule: 'formatDecimal', at: [] },
    ]);
    expect(notSendable({ weight: '2.5' }, fields)).toEqual([]);
  });

  test('a value that was not touched is not asked about, and neither is one that was cleared', () => {
    expect(notSendable({}, fields)).toEqual([]);
    expect(notSendable({ weight: null }, fields)).toEqual([]);
    expect(notSendable({ title: '2,5' }, fields)).toEqual([]);
  });
});
