import { describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { subscribers } from '../../testing/collections/subscribers/collection.ts';
import {
  checkStored,
  checkWrite,
  hasRequiredLocalizedField,
  MAX_TEXT_BYTES,
  requiredOnRow,
  type RowLeft,
  rowRefused,
  type WriteToCheck,
  writeRefused,
} from './check-write.ts';

const valid = { title: 'Naslov', status: 'idea' };

function check(input: unknown, overrides: Partial<WriteToCheck> = {}) {
  return checkWrite({
    collection: articles,
    operation: 'create',
    locale: 'hr',
    defaultLocale: 'hr',
    input,
    ...overrides,
  });
}

/** The problems as "field[locale]: rule", which is what a test should match on. */
function problems(input: unknown, overrides: Partial<WriteToCheck> = {}): string[] {
  const result = check(input, overrides);
  if (result.ok) return [];
  return result.problems.map(
    ({ field, locale, rule }) => `${field}${locale === undefined ? '' : `[${locale}]`}: ${rule}`,
  );
}

function values(input: unknown, overrides: Partial<WriteToCheck> = {}): Record<string, unknown> {
  const result = check(input, overrides);
  if (!result.ok) throw new Error(`Refused: ${JSON.stringify(result.problems)}`);
  return Object.fromEntries(result.values);
}

function collection(fields: FieldDefinitions, drafts = true): CollectionDefinition {
  return {
    schemaVersion: 1,
    id: 'col_aaaaaaaa',
    name: 'notes',
    labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
    drafts,
    fields,
  };
}

describe('the row an update leaves (ADR 0191)', () => {
  const full = {
    name: 'Ana',
    email: 'ana@example.test',
    list: 'press',
    greeting: 'Bok',
    note: null,
  };
  const left = (overrides: Partial<RowLeft> = {}): RowLeft => ({
    collection: subscribers,
    locale: 'hr',
    defaultLocale: 'hr',
    values: full,
    written: new Set(['note']),
    ...overrides,
  });
  const brief = (row: RowLeft): string[] =>
    requiredOnRow(row).map(
      ({ field, locale, rule }) => `${field}${locale === undefined ? '' : `[${locale}]`}: ${rule}`,
    );

  test('a row with a value for every field that is required on a save has no problem', () => {
    expect(requiredOnRow(left())).toEqual([]);
    expect(requiredOnRow(left({ locale: 'en' }))).toEqual([]);
  });

  test('a field without a value is a problem of the rule "required", at the field, for "true" as for "always"', () => {
    expect(requiredOnRow(left({ values: { ...full, email: null, name: null } }))).toEqual([
      {
        field: 'name',
        fieldPath: ['name'],
        rule: 'required',
        message:
          '"name" is required, and the document has no value for it. This update did not send one.',
      },
      {
        field: 'email',
        fieldPath: ['email'],
        rule: 'required',
        message:
          '"email" is required, and the document has no value for it. This update did not send one.',
      },
    ]);
  });

  test('a value that is not in the row at all is no value', () => {
    expect(brief(left({ values: {} })).sort()).toEqual([
      'email: required',
      'greeting[hr]: required',
      'list: required',
      'name: required',
    ]);
  });

  test('a field that is not required, or required only to publish, is not asked for', () => {
    // "note" of the subscribers is not required.
    expect(requiredOnRow(left({ values: { ...full, note: null } }))).toEqual([]);
    // "publishedOn" and "slug" of the articles are "required: true", with drafts.
    expect(
      brief({
        collection: articles,
        locale: 'hr',
        defaultLocale: 'hr',
        values: { title: null, status: null, slug: null, publishedOn: null },
        written: new Set(),
      }),
    ).toEqual(['title[hr]: required', 'status: required']);
  });

  test('the message says whether the update wrote the field', () => {
    const [problem] = requiredOnRow(
      left({ values: { ...full, email: null }, written: new Set(['email']) }),
    );
    expect(problem?.message).toBe(
      '"email" is required, and the document has no value for it. This update leaves it empty.',
    );
  });

  test('a localized field carries the default locale, and says which locale was written', () => {
    const values = { ...full, greeting: null };
    expect(requiredOnRow(left({ values }))).toEqual([
      {
        field: 'greeting',
        fieldPath: ['greeting'],
        locale: 'hr',
        rule: 'required',
        message:
          '"greeting" is required in the default locale, "hr", and the document has no value for it there. This update did not send one.',
      },
    ]);
    // Written in English, also when the update sent the field: it sent it for English.
    expect(
      requiredOnRow(left({ values, locale: 'en', written: new Set(['greeting']) }))[0],
    ).toEqual({
      field: 'greeting',
      fieldPath: ['greeting'],
      locale: 'hr',
      rule: 'required',
      message:
        '"greeting" is required in the default locale, "hr", and the document has no value for it there. This update wrote the locale "en": save a value in "hr" first.',
    });
  });

  test('no value of the row is in a problem or in the error', () => {
    const error = rowRefused(
      subscribers,
      requiredOnRow(left({ values: { ...full, email: null, name: 'zzsecretzz' } })),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toBe(
      'A document of "subscribers" was not saved: it would be left without 1 required value.',
    );
    expect(JSON.stringify([error.message, error.details])).not.toContain('zzsecretzz');
    expect(rowRefused(subscribers, requiredOnRow(left({ values: {} }))).message).toBe(
      'A document of "subscribers" was not saved: it would be left without 4 required values.',
    );
  });

  test('which collection needs the row of the default locale read', () => {
    // "greeting" of the subscribers and "title" of the articles.
    expect(hasRequiredLocalizedField(subscribers)).toBe(true);
    expect(hasRequiredLocalizedField(articles)).toBe(true);
    const text = { type: 'text', maxLength: 10 } as const;
    // Required only to publish, with drafts: not on a save.
    expect(
      hasRequiredLocalizedField(
        collection({ a: { id: 'fld_aaaaaaab', ...text, localized: true, required: true } }),
      ),
    ).toBe(false);
    // The same field without drafts is required on a save.
    expect(
      hasRequiredLocalizedField(
        collection({ a: { id: 'fld_aaaaaaab', ...text, localized: true, required: true } }, false),
      ),
    ).toBe(true);
    // Required on a save, and not localized.
    expect(
      hasRequiredLocalizedField(
        collection({ a: { id: 'fld_aaaaaaab', ...text, required: 'always' } }),
      ),
    ).toBe(false);
  });
});

describe('what a write is', () => {
  test('a create with its required fields is accepted, and the literal default is filled in', () => {
    expect(values({ title: 'Naslov' })).toEqual({ title: 'Naslov', status: 'idea' });
  });

  test('a field that is left out of an update stays out of what is written', () => {
    expect(values({ body: 'Tekst' }, { operation: 'update' })).toEqual({ body: 'Tekst' });
  });

  test('null clears a field', () => {
    expect(values({ body: null }, { operation: 'update' })).toEqual({ body: null });
  });

  test('an update does not fill in defaults', () => {
    expect(values({}, { operation: 'update' })).toEqual({});
  });

  describe('an empty text is no value (ADR 0097)', () => {
    test('in an update it clears the field, as null does', () => {
      expect(values({ body: '' }, { operation: 'update' })).toEqual({ body: null });
      expect(values({ body: '' }, { operation: 'update' })).toEqual(
        values({ body: null }, { operation: 'update' }),
      );
    });

    test('in a create it is what null is: no value, and no default instead of it', () => {
      expect(values({ ...valid, body: '' })).toEqual({ ...valid, body: null });
      const notes = collection({ note: { id: 'fld_aaaaaaab', type: 'text', default: 'none' } });
      expect(values({}, { collection: notes })).toEqual({ note: 'none' });
      expect(values({ note: '' }, { collection: notes })).toEqual({ note: null });
      expect(values({ note: null }, { collection: notes })).toEqual({ note: null });
    });

    test('the rules of the field do not see it: a minimum length and a pattern let it clear', () => {
      const notes = collection({
        code: { id: 'fld_aaaaaaab', type: 'text', minLength: 3, maxLength: 5, pattern: '^[A-Z]+$' },
      });
      expect(values({ code: '' }, { collection: notes })).toEqual({ code: null });
      expect(problems({ code: 'AB' }, { collection: notes })).toEqual(['code: minLength']);
    });

    test('only the empty string: a text of spaces is a value, kept as it was sent', () => {
      for (const body of [' ', '\n', '\t ', '\u00a0', '\u200b']) {
        expect(values({ body }, { operation: 'update' })).toEqual({ body });
      }
      const notes = collection({ code: { id: 'fld_aaaaaaab', type: 'text', minLength: 3 } });
      expect(problems({ code: '  ' }, { collection: notes })).toEqual(['code: minLength']);
    });

    test('only a text: an empty slug, option or date is refused as before', () => {
      expect(problems({ ...valid, slug: '' })).toEqual(['slug[hr]: format']);
      expect(problems({ ...valid, status: '' })).toEqual(['status: option']);
      expect(problems({ ...valid, publishedOn: '' })).toEqual(['publishedOn: format']);
    });

    test('a required text cannot be cleared with it', () => {
      expect(problems({ title: '' })).toEqual(['title[hr]: required']);
      expect(problems({ title: '' }, { operation: 'update' })).toEqual(['title[hr]: required']);
    });
  });

  test('a text is stored as it was sent: nothing is trimmed or normalized', () => {
    const title = '  Na\u0301slov  ';
    expect(values({ ...valid, title })['title']).toBe(title);
  });

  test.each<[string, unknown]>([
    ['a string', 'title'],
    ['a number', 7],
    ['an array', [valid]],
    ['null', null],
    ['undefined', undefined],
    ['a date', new Date(0)],
    ['an instance of a class', new Map([['title', 'Naslov']])],
  ])('%s is not a document', (_name, input) => {
    expect(problems(input)).toEqual([': notAnObject']);
  });

  test('an object without a prototype is a document', () => {
    const input = Object.assign(Object.create(null) as Record<string, unknown>, valid);
    expect(problems(input)).toEqual([]);
  });
});

describe('only the writable fields of the definition are accepted', () => {
  test.each(['id', '_version', '_createdAt', '_updatedAt', '_createdBy', '_created_at', 'titel'])(
    '"%s" is refused, not ignored',
    (key) => {
      expect(problems({ ...valid, [key]: 'x' })).toEqual([`${key}: unknownField`]);
    },
  );

  test.each(['__proto__', 'constructor', 'prototype'])('"%s" as a key is refused', (key) => {
    // JSON.parse makes "__proto__" an own property, which is how it arrives.
    const input = JSON.parse(`{"title":"Naslov","${key}":{"polluted":true}}`) as unknown;
    expect(problems(input)).toEqual([`${key}: forbiddenKey`]);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  test('a symbol as a key is refused', () => {
    expect(problems({ ...valid, [Symbol('title')]: 'x' })).toEqual([': unknownField']);
  });

  test('a read-only field is refused', () => {
    const notes = collection({ code: { id: 'fld_aaaaaaab', type: 'text', readOnly: true } });
    expect(problems({ code: 'x' }, { collection: notes })).toEqual(['code: readOnly']);
    expect(problems({ code: null }, { collection: notes })).toEqual(['code: readOnly']);
  });

  test('a field named like something every object has is looked up as an own key', () => {
    expect(problems({ ...valid, toString: 'x', hasOwnProperty: 'x' })).toEqual([
      'toString: unknownField',
      'hasOwnProperty: unknownField',
    ]);
  });

  test('every problem is reported, not only the first', () => {
    expect(problems({ title: 7, status: 'nope', extra: 1, publishedOn: '2026-02-30' })).toEqual([
      'extra: unknownField',
      'title[hr]: type',
      'status: option',
      'publishedOn: format',
    ]);
  });
});

describe('a value has exactly the type of its field', () => {
  test.each([
    ['a number', 7],
    ['zero', 0],
    ['a boolean', true],
    ['an array', ['Naslov']],
    ['an object', { $ne: 1 }],
    ['an object that turns itself into a string', { toString: () => 'Naslov' }],
    ['undefined', undefined],
  ])('%s is not a text', (_name, value) => {
    expect(problems({ ...valid, body: value })).toEqual(['body[hr]: type']);
  });

  test.each(['status', 'publishedOn', 'slug'])('"%s" takes no number', (field) => {
    expect(problems({ ...valid, [field]: 20260101 })[0]).toMatch(new RegExp(`^${field}.*: type$`));
  });

  test.each([
    ['a NUL character', 'a\0b'],
    ['a lone high surrogate', 'a\uD83Db'],
    ['a lone low surrogate', 'a\uDE42b'],
  ])('%s is not text', (_name, value) => {
    expect(problems({ ...valid, body: value })).toEqual(['body[hr]: invalidText']);
  });

  test('a surrogate pair is text', () => {
    expect(problems({ ...valid, body: 'a\uD83D\uDE42b' })).toEqual([]);
  });
});

describe('every text has an upper limit', () => {
  test('a text of exactly the limit is accepted, and one byte more is not', () => {
    expect(problems({ ...valid, body: 'a'.repeat(MAX_TEXT_BYTES) })).toEqual([]);
    expect(problems({ ...valid, body: 'a'.repeat(MAX_TEXT_BYTES + 1) })).toEqual([
      'body[hr]: tooLarge',
    ]);
  });

  test('the limit is in bytes, not in characters', () => {
    // "č" is two bytes in UTF-8.
    expect(problems({ ...valid, body: 'č'.repeat(MAX_TEXT_BYTES / 2) })).toEqual([]);
    expect(problems({ ...valid, body: 'č'.repeat(MAX_TEXT_BYTES / 2 + 1) })).toEqual([
      'body[hr]: tooLarge',
    ]);
  });

  test('the limit holds for a slug and an enum too', () => {
    const huge = 'a'.repeat(MAX_TEXT_BYTES + 1);
    expect(problems({ ...valid, slug: huge, status: huge })).toEqual([
      'slug[hr]: tooLarge',
      'status: tooLarge',
    ]);
  });
});

describe('the rules of the definition', () => {
  test('lengths are counted in code points', () => {
    const notes = collection({
      code: { id: 'fld_aaaaaaab', type: 'text', minLength: 2, maxLength: 3 },
    });
    const of = (code: string) => problems({ code }, { collection: notes });
    expect(of('a')).toEqual(['code: minLength']);
    expect(of('ab')).toEqual([]);
    expect(of('🙂🙂🙂')).toEqual([]);
    expect(of('🙂🙂🙂🙂')).toEqual(['code: maxLength']);
  });

  test('the title of an article is at most 200 characters', () => {
    expect(problems({ ...valid, title: 'a'.repeat(200) })).toEqual([]);
    expect(problems({ ...valid, title: 'a'.repeat(201) })).toEqual(['title[hr]: maxLength']);
  });

  test('a pattern', () => {
    const notes = collection({
      code: { id: 'fld_aaaaaaab', type: 'text', maxLength: 10, pattern: '^[A-Z]+-[0-9]+$' },
    });
    expect(problems({ code: 'AB-12' }, { collection: notes })).toEqual([]);
    expect(problems({ code: 'ab-12' }, { collection: notes })).toEqual(['code: pattern']);
  });

  test('a value longer than maxLength is refused without the pattern running', () => {
    // On this input the pattern backtracks without end: were it run, the
    // test would not finish.
    const notes = collection({
      code: { id: 'fld_aaaaaaab', type: 'text', maxLength: 10, pattern: '^(a+)+$' },
    });
    const started = performance.now();
    expect(problems({ code: `${'a'.repeat(60)}!` }, { collection: notes })).toEqual([
      'code: maxLength',
    ]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test.each([
    ['no maxLength', {}],
    ['a maxLength above the limit', { maxLength: 1001 }],
  ])(
    'a pattern with %s is neither run nor dropped: the check fails as a fault of the program',
    (_name, limit) => {
      const notes = collection({
        code: { id: 'fld_aaaaaaab', type: 'text', pattern: '^(a+)+$', ...limit },
        other: { id: 'fld_aaaaaaac', type: 'text' },
      });
      const started = performance.now();
      for (const input of [{ code: `${'a'.repeat(60)}!` }, { code: 'aaa' }, { other: 'x' }, {}]) {
        expect(() => check(input, { collection: notes })).toThrow(
          expect.objectContaining({ code: 'CONFIG_PATTERN_WITHOUT_MAX_LENGTH' }),
        );
      }
      expect(performance.now() - started).toBeLessThan(1000);
    },
  );

  test.each(['idea', 'writing', 'ready'])('"%s" is an option', (status) => {
    expect(problems({ ...valid, status })).toEqual([]);
  });

  test.each(['Idea', 'idea ', 'published', ''])('"%s" is not an option', (status) => {
    expect(problems({ ...valid, status })).not.toEqual([]);
  });

  test.each(['2026-12-11', '2024-02-29'])('%s is a date', (publishedOn) => {
    expect(problems({ ...valid, publishedOn })).toEqual([]);
  });

  test.each(['2026-02-30', '2025-02-29', '2026-1-1', '11.12.2026.', '2026-12-11T00:00:00Z', ''])(
    '"%s" is not a date',
    (publishedOn) => {
      expect(problems({ ...valid, publishedOn })).toEqual(['publishedOn: format']);
    },
  );

  test('the limits of a date', () => {
    const notes = collection({
      day: { id: 'fld_aaaaaaab', type: 'date', min: '2026-01-01', max: '2026-12-31' },
    });
    const of = (day: string) => problems({ day }, { collection: notes });
    expect(of('2025-12-31')).toEqual(['day: min']);
    expect(of('2026-01-01')).toEqual([]);
    expect(of('2026-12-31')).toEqual([]);
    expect(of('2027-01-01')).toEqual(['day: max']);
  });
});

describe('a slug that was sent is checked and never adjusted', () => {
  test.each(['naslov', 'moj-prvi-clanak', 'a1-b2', '2026'])('"%s" is a slug', (slug) => {
    expect(values({ ...valid, slug })['slug']).toBe(slug);
  });

  test.each([
    'Naslov',
    'članak',
    'moj--clanak',
    '-naslov',
    'naslov-',
    'moj clanak',
    'moj_clanak',
    'naslov\n',
    ' naslov',
    'a/b',
  ])('"%s" is refused', (slug) => {
    expect(problems({ ...valid, slug })).toEqual(['slug[hr]: format']);
  });

  test('an empty slug is refused: a slug is generated before the check, never after it', () => {
    expect(problems({ ...valid, slug: '' })).toEqual(['slug[hr]: format']);
  });

  test('a slug of 200 characters is the longest: every slug has that limit, also when the field names none', () => {
    expect(values({ ...valid, slug: 'a'.repeat(200) })['slug']).toHaveLength(200);
    expect(problems({ ...valid, slug: 'a'.repeat(201) })).toEqual(['slug[hr]: maxLength']);
  });

  test('a field may lower the limit', () => {
    const short = collection({
      title: { id: 'fld_aaaaaaab', type: 'text' },
      slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title', maxLength: 5 },
    });
    expect(check({ slug: 'abcde' }, { collection: short }).ok).toBe(true);
    expect(check({ slug: 'abcdef' }, { collection: short }).ok).toBe(false);
  });

  test.each([0, 201, 1.5])(
    'a definition with a limit of %d did not pass the config validator, and no write is checked against it',
    (maxLength) => {
      const broken = collection({
        title: { id: 'fld_aaaaaaab', type: 'text' },
        slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title', maxLength },
      });
      expect(() => check({}, { collection: broken })).toThrow(
        expect.objectContaining({ code: 'CONFIG_INVALID_LIMIT' }) as Error,
      );
    },
  );

  test('a slug may be left out or cleared', () => {
    expect(problems(valid)).toEqual([]);
    expect(values({ ...valid, slug: null })['slug']).toBeNull();
  });
});

describe('required', () => {
  test('a field that is always required must be there on a create', () => {
    expect(problems({})).toEqual(['title[hr]: required']);
    expect(problems({ title: null })).toEqual(['title[hr]: required']);
  });

  test('an empty string is not a value', () => {
    expect(problems({ title: '' })).toEqual(['title[hr]: required']);
  });

  test('a default satisfies it, and null against a default does not', () => {
    expect(problems({ title: 'Naslov' })).toEqual([]);
    expect(problems({ title: 'Naslov', status: null })).toEqual(['status: required']);
  });

  test('a generated default satisfies it', () => {
    const notes = collection({
      day: { id: 'fld_aaaaaaab', type: 'date', required: 'always', defaultFrom: 'now' },
    });
    expect(problems({}, { collection: notes })).toEqual([]);
  });

  test('an update may leave it out, and may not clear it', () => {
    const update = { operation: 'update' } as const;
    expect(problems({ body: 'Tekst' }, update)).toEqual([]);
    expect(problems({ title: null }, update)).toEqual(['title[hr]: required']);
    expect(problems({ title: '' }, update)).toEqual(['title[hr]: required']);
    expect(problems({ status: null }, update)).toEqual(['status: required']);
  });

  test('a field that is required on publish may be empty in a draft', () => {
    expect(problems({ ...valid, publishedOn: null })).toEqual([]);
    expect(problems({ publishedOn: null }, { operation: 'update' })).toEqual([]);
  });

  test('in a collection without drafts, required holds on every save', () => {
    const notes = collection({ day: { id: 'fld_aaaaaaab', type: 'date', required: true } }, false);
    expect(problems({}, { collection: notes })).toEqual(['day: required']);
    expect(problems({ day: null }, { collection: notes, operation: 'update' })).toEqual([
      'day: required',
    ]);
  });

  // ADR 0185: there is no later moment to check it at, so "required: true"
  // is checked as "required: 'always'" is, by the same code. The test
  // collection without drafts has one such field in the main table
  // ("email"), one localized ("greeting"), and "name" with 'always'.
  describe('in the test collection without drafts, "true" and "always" are one rule', () => {
    const one = { name: 'Ana', email: 'ana@example.test', list: 'press', greeting: 'Bok' };
    const of = { collection: subscribers };
    const update = { ...of, operation: 'update' as const };

    test('a create without them names each', () => {
      expect(problems({}, of).sort()).toEqual([
        'email: required',
        'greeting[hr]: required',
        'list: required',
        'name: required',
      ]);
      expect(problems(one, of)).toEqual([]);
    });

    test('an update that clears one is refused, for "true" as for "always"', () => {
      expect(problems({ email: null }, update)).toEqual(['email: required']);
      expect(problems({ email: '' }, update)).toEqual(['email: required']);
      expect(problems({ name: null }, update)).toEqual(['name: required']);
      expect(problems({ greeting: null }, update)).toEqual(['greeting[hr]: required']);
    });

    // The check of a write sees what was sent, and not the row. A field
    // that is required and was not sent is not looked at here, for "true"
    // exactly as for "always": whether the row has a value for it is asked
    // after the row is written, by `requiredOnRow` (ADR 0191).
    test('an update that does not send a required field is not asked about it by this check', () => {
      expect(problems({ note: 'x' }, update)).toEqual([]);
      expect(problems({}, update)).toEqual([]);
    });

    test('the localized one is required in the default locale only', () => {
      const en = { locale: 'en', defaultLocale: 'hr' };
      // A document is created in the default locale first, whatever is sent.
      expect(problems(one, { ...of, ...en })).toEqual(['greeting[hr]: required']);
      // In another locale an update may leave it out, or clear it: the
      // value of the default locale is asked for on the row (ADR 0191).
      expect(problems({ note: 'x' }, { ...update, ...en })).toEqual([]);
      expect(problems({ greeting: null }, { ...update, ...en })).toEqual([]);
      // A field of the main table is required in every locale of a write.
      expect(problems({ email: null }, { ...update, ...en })).toEqual(['email: required']);
    });
  });

  describe('on a localized field it holds in the default locale', () => {
    const en = { locale: 'en', defaultLocale: 'hr' };

    test('another locale may clear it or leave it out', () => {
      expect(problems({ title: null }, { ...en, operation: 'update' })).toEqual([]);
      expect(problems({ body: 'Text' }, { ...en, operation: 'update' })).toEqual([]);
    });

    test('a document cannot be created in another locale first', () => {
      expect(problems({ title: 'Title' }, en)).toEqual(['title[hr]: required']);
    });

    test('a field that is not localized is required in every locale of a write', () => {
      expect(problems({ status: null }, { ...en, operation: 'update' })).toEqual([
        'status: required',
      ]);
    });

    test('a collection without such a field can be created in any locale', () => {
      const notes = collection({ text: { id: 'fld_aaaaaaab', type: 'text', localized: true } });
      expect(problems({ text: 'Text' }, { ...en, collection: notes })).toEqual([]);
    });
  });
});

describe('a problem never repeats what was sent', () => {
  const secret = 'hunter2-hunter2';

  test.each([
    ['a text that is too long', { title: secret.repeat(20) }],
    ['a value that is not an option', { ...valid, status: secret }],
    ['a value that is not a date', { ...valid, publishedOn: secret }],
    ['a value that is not a slug', { ...valid, slug: secret.toUpperCase() }],
    ['a value of the wrong type', { ...valid, body: { secret } }],
    ['the value of an unknown key', { ...valid, extra: secret }],
  ])('%s', (_name, input) => {
    const result = check(input);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result).toLowerCase()).not.toContain('hunter2');
    if (!result.ok) {
      const error = writeRefused(articles, result.problems);
      expect(JSON.stringify([error.message, error.details]).toLowerCase()).not.toContain('hunter2');
    }
  });

  test('an unknown key is cut to 64 characters', () => {
    const result = check({ ...valid, ['k'.repeat(5000)]: 1 });
    expect(result.ok ? [] : result.problems.map((problem) => problem.field)).toEqual([
      'k'.repeat(64),
    ]);
  });

  test('control characters are removed from an unknown key', () => {
    const key = 'a\r\nb\u001b[31mc\u0000d\u202ee\u2028f';
    const result = check({ ...valid, [key]: 1 });
    expect(result.ok ? [] : result.problems.map((problem) => problem.field)).toEqual([
      'ab[31mcdef',
    ]);
  });
});

describe('the error of a refused write', () => {
  test('has the code VALIDATION_FAILED and lists the problems', () => {
    const result = check({ title: 7, extra: 1 });
    if (result.ok) throw new Error('Expected a refusal.');
    const error = writeRefused(articles, result.problems);
    expect(error).toBeInstanceOf(CmsError);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toContain('2 problems');
    expect(error.details).toEqual({ collection: 'articles', problems: result.problems });
    expect(() => JSON.stringify(error.details)).not.toThrow();
  });
});

describe('the kind of a value (ADR 0154)', () => {
  const notes = collection({
    title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 5 },
    count: { id: 'fld_aaaaaaac', type: 'integer', min: -10, max: 1000 },
    rank: { id: 'fld_aaaaaaad', type: 'integer', default: 7 },
  });
  const on = { collection: notes };
  const updating = { collection: notes, operation: 'update' } as const;

  test('a whole number is written as it is, and a literal default is a number', () => {
    expect(values({ count: 5 }, on)).toEqual({ count: 5, rank: 7 });
    expect(values({ count: -10, rank: 0 }, on)).toEqual({ count: -10, rank: 0 });
    expect(values({ count: 1000 }, updating)).toEqual({ count: 1000 });
  });

  test('5.0 is 5 once JSON is parsed, and is accepted', () => {
    expect(values(JSON.parse('{"count": 5.0, "rank": -0}'), on)).toEqual({ count: 5, rank: -0 });
  });

  test('zero is a value: it satisfies a required field and is no empty field', () => {
    const required = collection({
      rank: { id: 'fld_aaaaaaad', type: 'integer', required: 'always' },
    });
    expect(values({ rank: 0 }, { collection: required })).toEqual({ rank: 0 });
    expect(problems({}, { collection: required })).toEqual(['rank: required']);
    expect(problems({ rank: null }, { collection: required })).toEqual(['rank: required']);
  });

  const flags = collection({
    done: { id: 'fld_aaaaaaae', type: 'boolean' },
    active: { id: 'fld_aaaaaaaf', type: 'boolean', default: true },
    hidden: { id: 'fld_aaaaaaag', type: 'boolean', default: false },
  });

  test('true and false are written as they are, and a literal default is a boolean, false too (ADR 0147)', () => {
    expect(values({ done: true }, { collection: flags })).toEqual({
      done: true,
      active: true,
      hidden: false,
    });
    expect(values({ done: false, active: false, hidden: true }, { collection: flags })).toEqual({
      done: false,
      active: false,
      hidden: true,
    });
    expect(values({ done: false }, { collection: flags, operation: 'update' })).toEqual({
      done: false,
    });
  });

  test('false is a value: it satisfies a required field; null and nothing do not', () => {
    const required = collection({
      done: { id: 'fld_aaaaaaae', type: 'boolean', required: 'always' },
    });
    expect(values({ done: false }, { collection: required })).toEqual({ done: false });
    expect(problems({}, { collection: required })).toEqual(['done: required']);
    expect(problems({ done: null }, { collection: required })).toEqual(['done: required']);
  });

  test('null clears a boolean: the third state', () => {
    expect(values({ done: null }, { collection: flags, operation: 'update' })).toEqual({
      done: null,
    });
  });

  test.each([0, 1, -1, 'true', 'false', '', 'yes', 'on', [true], { value: true }, {}])(
    'a boolean field refuses %j: nothing is read as true or false',
    (value) => {
      expect(problems({ done: value }, { collection: flags })).toEqual(['done: type']);
      expect(problems({ done: value }, { collection: flags, operation: 'update' })).toEqual([
        'done: type',
      ]);
    },
  );

  test.each([true, false])('a field of text and an integer field refuse %j', (value) => {
    expect(problems({ title: value, count: value }, on)).toEqual(['title: type', 'count: type']);
  });

  test('null clears an integer', () => {
    expect(values({ count: null }, updating)).toEqual({ count: null });
  });

  test.each(['5', '', ' ', '5.0', '0x10', 'five', true, false, [5], ['5'], { value: 5 }, {}])(
    'an integer field refuses %j: nothing is converted into a number',
    (value) => {
      expect(problems({ count: value }, on)).toEqual(['count: type']);
      expect(problems({ count: value }, updating)).toEqual(['count: type']);
    },
  );

  test.each([5.5, -0.1, 1e-7, NaN, Infinity, -Infinity, 2_147_483_648, -2_147_483_649, 1e21])(
    'an integer field refuses %d: a number, and not a whole one of 32 bits; nothing is rounded',
    (value) => {
      expect(problems({ rank: value }, on)).toEqual(['rank: type']);
    },
  );

  test('the ends of 32 bits are values, and the limits of the field are its own rules', () => {
    expect(values({ rank: 2_147_483_647 }, updating)).toEqual({ rank: 2_147_483_647 });
    expect(values({ rank: -2_147_483_648 }, updating)).toEqual({ rank: -2_147_483_648 });
    expect(problems({ count: -11 }, on)).toEqual(['count: min']);
    expect(problems({ count: 1001 }, on)).toEqual(['count: max']);
  });

  test.each([5, 0, 5.5, NaN, true, false, ['a'], { value: 'a' }])(
    'a text field refuses %j: nothing is converted into text',
    (value) => {
      expect(problems({ title: value }, on)).toEqual(['title: type']);
    },
  );

  test('the kind is checked before anything else looks at the value', () => {
    // A number that would be too long as text, and an array that would be
    // too large: neither is measured, both are of the wrong kind.
    expect(problems({ title: 123_456_789 }, on)).toEqual(['title: type']);
    expect(problems({ title: ['x'.repeat(MAX_TEXT_BYTES + 1)] }, on)).toEqual(['title: type']);
  });

  test('a message never repeats the value', () => {
    const result = check({ count: 123_456, rank: 98_765.5, title: 424_242 }, on);
    if (result.ok) throw new Error('accepted');
    expect(result.problems.map((problem) => problem.rule)).toEqual(['type', 'max', 'type']);
    expect(JSON.stringify(result.problems)).not.toMatch(/123456|98765|424242/);
  });

  test('what a row holds is of the kind of its field, or the program is at fault', () => {
    const { count, title } = notes.fields;
    if (count === undefined || title === undefined) throw new Error('no field');
    expect(checkStored('count', count, 5)).toEqual([]);
    expect(checkStored('count', count, 5000)).toMatchObject([{ rule: 'max' }]);
    expect(() => checkStored('count', count, '5')).toThrow(TypeError);
    expect(() => checkStored('title', title, 5)).toThrow(TypeError);
  });
});

describe('where a problem is (ADR 0170)', () => {
  const paths = (input: unknown, overrides: Partial<WriteToCheck> = {}): unknown[] => {
    const result = check(input, overrides);
    return result.ok ? [] : result.problems.map(({ field, fieldPath }) => [field, fieldPath]);
  };

  test('a problem at a field has a path that starts at the field, whatever the rule', () => {
    expect(paths({ title: 7, status: 'nope', publishedOn: '2026-02-30' })).toEqual([
      ['title', ['title']],
      ['status', ['status']],
      ['publishedOn', ['publishedOn']],
    ]);
    // A field that was not sent and is required, and one that is read-only.
    expect(paths({})).toEqual([['title', ['title']]]);
    const notes = collection({ code: { id: 'fld_aaaaaaab', type: 'text', readOnly: true } });
    expect(paths({ code: 'x' }, { collection: notes })).toEqual([['code', ['code']]]);
  });

  test('a problem at no field has none: the document itself, and a key that is no field', () => {
    expect(paths([])).toEqual([['', undefined]]);
    expect(paths({ ...valid, [Symbol('title')]: 'x' })).toEqual([['', undefined]]);
    expect(paths({ ...valid, titel: 'x' })).toEqual([['titel', undefined]]);
    expect(paths(JSON.parse('{"title":"Naslov","__proto__":{}}'))).toEqual([
      ['__proto__', undefined],
    ]);
  });

  test('no step of a path is a key a client wrote: every one is a field of the definition', () => {
    const keys = ['MARK-7f3a', 'title.x', '0', 'a'.repeat(500), 'toString', 'fieldPath'];
    const sent = Object.fromEntries(keys.map((key) => [key, 'x']));
    const result = check({ ...sent, title: 7, status: 'nope' });
    if (result.ok) throw new Error('Accepted.');

    const steps = result.problems.flatMap((problem) => problem.fieldPath ?? []);
    expect(steps).toEqual(['title', 'status']);
    for (const step of steps) expect(Object.hasOwn(articles.fields, step)).toBe(true);
  });
});

describe('a list (ADR 0180)', () => {
  const tagged = collection({
    tags: {
      id: 'fld_aaaaaaab',
      type: 'enum',
      multiple: true,
      options: [{ value: 'a' }, { value: 'b' }, { value: 'c' }],
    },
  });
  const paths = (input: unknown): unknown[] => {
    const result = check(input, { collection: tagged });
    return result.ok ? [] : result.problems.map(({ fieldPath, rule }) => [fieldPath, rule]);
  };

  test('the count is judged before one element is read: a list that is too long has that one problem, at the field', () => {
    // Four elements for three options, and not one of them an option.
    expect(paths({ tags: [1, {}, 'x', ['a']] })).toEqual([[['tags'], 'maxItems']]);
    // An element that would throw if it were read is not read.
    const trap = new Proxy([0, 1, 2, 3], {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) throw new Error('An element was read.');
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    expect(paths({ tags: trap })).toEqual([[['tags'], 'maxItems']]);
  });

  test('then each element by its kind, at its position, and the options and repeats only for a list that passed', () => {
    expect(paths({ tags: ['a', 7, null] })).toEqual([
      [['tags', 1], 'type'],
      [['tags', 2], 'type'],
    ]);
    expect(paths({ tags: ['a', 'x', 'a'] })).toEqual([
      [['tags', 1], 'option'],
      [['tags', 2], 'duplicate'],
    ]);
  });

  test('what is no list is refused at the field, and nothing is made into one', () => {
    for (const value of ['a', '{a,b}', '["a"]', 7, true, { 0: 'a', length: 1 }]) {
      expect(paths({ tags: value })).toEqual([[['tags'], 'type']]);
    }
  });

  test('the empty list is no value, and a list that is taken is a list of its own in the order it was sent', () => {
    const empty = check({ tags: [] }, { collection: tagged });
    expect(empty.ok && Object.fromEntries(empty.values)).toEqual({ tags: null });
    const sent = ['c', 'a'];
    const taken = check({ tags: sent }, { collection: tagged });
    const value = taken.ok ? taken.values.get('tags') : undefined;
    expect(value).toEqual(['c', 'a']);
    expect(value).not.toBe(sent);
  });
});
