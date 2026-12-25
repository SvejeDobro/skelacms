import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { Perspective } from '../../schema/infer-document.ts';
import {
  type CheckedQuery,
  checkQuery,
  type Condition,
  DEFAULT_LIMIT,
  MAX_CONDITIONS,
  MAX_VALUES_IN_A_LIST,
  queryRefused,
} from './check-query.ts';
import { MAX_FILTER_TEXT_LENGTH } from './check-value.ts';

/** A field and a collection are named "content" on purpose: a name is never a schema. */
const content: CollectionDefinition = {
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
};

const ID = '019b0000-0000-7000-8000-000000000001';
const LONE_SURROGATE = String.fromCharCode(0xd800);
/** A bell and a right-to-left override. */
const CONTROLS = String.fromCharCode(7, 0x202e);

function check(input: unknown, perspective: Perspective = 'published', locale = 'hr') {
  return checkQuery({
    collection: content,
    perspective,
    locale,
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    input,
  });
}

function problems(input: unknown, perspective: Perspective = 'published'): string[] {
  const checked = check(input, perspective);
  return checked.ok ? [] : checked.problems.map((problem) => `${problem.path}: ${problem.rule}`);
}

function filterOf(filter: unknown, perspective: Perspective = 'published'): Condition | undefined {
  const checked = check({ filter }, perspective);
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.query.filter;
}

/** A condition without the field objects, to compare by eye. */
function plain(condition: Condition | undefined): unknown {
  if (condition === undefined) return undefined;
  switch (condition.kind) {
    case 'and':
    case 'or':
      return { [condition.kind]: condition.conditions.map(plain) };
    case 'not':
      return { not: plain(condition.condition) };
    case 'compare':
    case 'match':
      return [condition.field.name, condition.operator, condition.value];
    case 'in':
      return [condition.field.name, 'in', condition.values];
    case 'holds':
      return [condition.field.name, condition.which, condition.values];
    case 'empty':
      return [condition.field.name, condition.isEmpty ? 'empty' : 'not empty'];
  }
}

describe('the shape of a query', () => {
  test('an empty query lists everything, newest first, 25 at a time', () => {
    const checked = check({});
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.query.filter).toBeUndefined();
    expect(checked.query.limit).toBe(DEFAULT_LIMIT);
    expect(checked.query.sort.map((key) => [key.field.name, key.direction])).toEqual([
      ['_createdAt', 'desc'],
      ['id', 'desc'],
    ]);
    expect(checked.query.perspective).toBe('published');
    expect(checked.query.locale).toBe('hr');
  });

  test.each([null, 'filter', 7, [], new Date(0)])('%j is not a query', (input) => {
    expect(problems(input)).toEqual([': notAnObject']);
  });

  test('a key that is no part of a query is refused, not ignored', () => {
    expect(problems({ where: {}, offset: 3 })).toEqual(['where: unknownKey', 'offset: unknownKey']);
  });

  test('a locale that is not a locale of the project is refused', () => {
    expect(check({}, 'published', 'de')).toMatchObject({
      ok: false,
      problems: [{ path: 'locale', rule: 'locale' }],
    });
  });

  test('every problem is reported, not only the first', () => {
    expect(
      problems({ filter: { nope: { eq: 'a' }, status: { eq: 'x' } }, sort: 'title', limit: 0 }),
    ).toEqual([
      'filter.nope: unknownField',
      'filter.status.eq: option',
      'sort: notAList',
      'limit: limit',
    ]);
  });
});

describe('a filter', () => {
  test('fields of one object, and operators of one field, are joined by "and"', () => {
    expect(
      plain(
        filterOf({ status: { eq: 'ready' }, publishedOn: { gte: '2026-01-01', lt: '2027-01-01' } }),
      ),
    ).toEqual({
      and: [
        ['status', 'eq', 'ready'],
        {
          and: [
            ['publishedOn', 'gte', '2026-01-01'],
            ['publishedOn', 'lt', '2027-01-01'],
          ],
        },
      ],
    });
  });

  test('"and", "or" and "not" nest', () => {
    expect(
      plain(
        filterOf({
          or: [{ status: { eq: 'ready' } }, { not: { title: { contains: 'kava' } } }],
        }),
      ),
    ).toEqual({ or: [['status', 'eq', 'ready'], { not: ['title', 'contains', 'kava'] }] });
  });

  test('an empty filter is no filter', () => {
    expect(filterOf({})).toBeUndefined();
  });

  test('every operator of every type', () => {
    expect(
      plain(
        filterOf({
          and: [
            { title: { eq: 'a', ne: 'b', in: ['c'], contains: 'd', startsWith: 'e', null: false } },
            { slug: { eq: 'a', ne: 'b', in: ['c'], startsWith: 'd', null: true } },
            { status: { eq: 'idea', ne: 'ready', in: ['idea', 'ready'], null: false } },
            { publishedOn: { eq: '2026-02-28', lte: '2026-03-01', gt: '2026-01-01' } },
            { id: { eq: ID.toUpperCase(), in: [ID] } },
            {
              _createdAt: { gte: '2026-01-31T12:00:00.000Z' },
              _updatedAt: { lt: '2027-01-01T00:00:00.000Z' },
            },
          ],
        }),
      ),
    ).toMatchObject({
      and: [
        {
          and: [
            ['title', 'eq', 'a'],
            ['title', 'ne', 'b'],
            ['title', 'in', ['c']],
            ['title', 'contains', 'd'],
            ['title', 'startsWith', 'e'],
            ['title', 'not empty'],
          ],
        },
        { and: expect.any(Array) as unknown },
        { and: expect.any(Array) as unknown },
        { and: expect.any(Array) as unknown },
        // An id is bound in the form PostgreSQL writes it.
        {
          and: [
            ['id', 'eq', ID],
            ['id', 'in', [ID]],
          ],
        },
        {
          and: [
            ['_createdAt', 'gte', '2026-01-31T12:00:00.000Z'],
            ['_updatedAt', 'lt', '2027-01-01T00:00:00.000Z'],
          ],
        },
      ],
    });
  });

  test.each([
    [{ slug: { contains: 'a' } }, 'filter.slug.contains: unknownOperator'],
    [{ status: { startsWith: 'i' } }, 'filter.status.startsWith: unknownOperator'],
    [{ status: { gt: 'idea' } }, 'filter.status.gt: unknownOperator'],
    [{ id: { ne: ID } }, 'filter.id.ne: unknownOperator'],
    [{ id: { null: true } }, 'filter.id.null: unknownOperator'],
    [{ _createdAt: { eq: '2026-01-31T12:00:00.000Z' } }, 'filter._createdAt.eq: unknownOperator'],
    [{ title: { regex: '(a+)+$' } }, 'filter.title.regex: unknownOperator'],
    [{ title: { like: '%' } }, 'filter.title.like: unknownOperator'],
    [{ title: { matches: 'a' } }, 'filter.title.matches: unknownOperator'],
    [{ title: { toString: 'a' } }, 'filter.title.toString: unknownOperator'],
  ])('an operator the type does not have: %j', (filter, problem) => {
    expect(problems({ filter })).toEqual([problem]);
  });

  test.each([
    [{ title: { eq: 7 } }, 'filter.title.eq: type'],
    [{ title: { eq: null } }, 'filter.title.eq: type'],
    [{ title: { eq: { toString: 'x' } } }, 'filter.title.eq: type'],
    [{ title: { eq: ['a'] } }, 'filter.title.eq: type'],
    [{ title: { null: 'true' } }, 'filter.title.null: type'],
    [{ title: { in: 'a' } }, 'filter.title.in: notAList'],
    [{ title: { in: [] } }, 'filter.title.in: empty'],
    [{ title: { in: ['a', 7] } }, 'filter.title.in[1]: type'],
    [{ title: {} }, 'filter.title: empty'],
    [{ title: 'a' }, 'filter.title: notAnObject'],
    [{ title: { eq: 'a\0b' } }, 'filter.title.eq: invalidText'],
    [{ title: { eq: LONE_SURROGATE } }, 'filter.title.eq: invalidText'],
    [{ status: { eq: 'published' } }, 'filter.status.eq: option'],
    [{ status: { in: ['idea', 'nope'] } }, 'filter.status.in[1]: option'],
    [{ publishedOn: { eq: '2026-02-30' } }, 'filter.publishedOn.eq: format'],
    [{ publishedOn: { gt: '2026-1-1' } }, 'filter.publishedOn.gt: format'],
    [{ publishedOn: { gt: '2026-01-01T00:00:00.000Z' } }, 'filter.publishedOn.gt: format'],
    [{ id: { eq: 'not-a-uuid' } }, 'filter.id.eq: format'],
    [{ id: { eq: `${ID}'; drop table x; --` } }, 'filter.id.eq: format'],
    [{ _createdAt: { gt: '2026-01-31' } }, 'filter._createdAt.gt: format'],
    [{ _createdAt: { gt: '2026-01-31T12:00:00Z' } }, 'filter._createdAt.gt: format'],
    [{ _createdAt: { gt: '2026-02-30T12:00:00.000Z' } }, 'filter._createdAt.gt: format'],
    [{ _createdAt: { gt: '2026-01-31T12:00:00.000+01:00' } }, 'filter._createdAt.gt: format'],
    [{ and: {} }, 'filter.and: notAList'],
    [{ or: [] }, 'filter.or: empty'],
    [{ or: ['a'] }, 'filter.or[0]: notAnObject'],
    [{ not: [] }, 'filter.not: notAnObject'],
    [JSON.parse('{"__proto__": {"eq": "a"}}') as unknown, 'filter.__proto__: forbiddenKey'],
    [{ constructor: { eq: 'a' } }, 'filter.constructor: forbiddenKey'],
  ])('a value or a shape that is refused: %j', (filter, problem) => {
    expect(problems({ filter })).toEqual([problem]);
  });

  test("wildcards of LIKE are plain characters of a value here; escaping them is the translation's work", () => {
    expect(plain(filterOf({ title: { contains: '100%_\\' } }))).toEqual([
      'title',
      'contains',
      '100%_\\',
    ]);
  });

  test('a text value has at most 1000 characters, counted in code points', () => {
    expect(problems({ filter: { title: { eq: 'a'.repeat(MAX_FILTER_TEXT_LENGTH) } } })).toEqual([]);
    expect(problems({ filter: { title: { eq: '😀'.repeat(MAX_FILTER_TEXT_LENGTH) } } })).toEqual(
      [],
    );
    expect(problems({ filter: { title: { eq: 'a'.repeat(MAX_FILTER_TEXT_LENGTH + 1) } } })).toEqual(
      ['filter.title.eq: tooLong'],
    );
    expect(problems({ filter: { title: { contains: 'a'.repeat(1_000_000) } } })).toEqual([
      'filter.title.contains: tooLong',
    ]);
  });

  test('"in" takes at most 100 values', () => {
    const values = (count: number) => Array.from({ length: count }, (_, index) => `v${index}`);
    expect(problems({ filter: { title: { in: values(MAX_VALUES_IN_A_LIST) } } })).toEqual([]);
    expect(problems({ filter: { title: { in: values(MAX_VALUES_IN_A_LIST + 1) } } })).toEqual([
      'filter.title.in: tooManyValues',
    ]);
  });

  test('a filter nests at most 5 deep', () => {
    const nested = (depth: number): unknown =>
      depth === 0 ? { status: { eq: 'idea' } } : { not: nested(depth - 1) };
    expect(problems({ filter: nested(4) })).toEqual([]);
    expect(problems({ filter: nested(5) })).toEqual(['filter.not.not.not.not.not: tooDeep']);
    const lists = (depth: number): unknown =>
      depth === 0 ? { status: { eq: 'idea' } } : { or: [lists(depth - 1)] };
    expect(problems({ filter: lists(4) })).toEqual([]);
    expect(problems({ filter: lists(5) })).toHaveLength(1);
    // Far deeper than the limit: refused at the limit, without walking the rest.
    expect(problems({ filter: nested(5000) })).toEqual(['filter.not.not.not.not.not: tooDeep']);
  });

  test('a filter has at most 50 conditions', () => {
    const many = (count: number) => ({
      or: Array.from({ length: count }, () => ({ status: { eq: 'idea' } })),
    });
    expect(problems({ filter: many(MAX_CONDITIONS) })).toEqual([]);
    expect(problems({ filter: many(MAX_CONDITIONS + 1) })).toEqual([
      'filter.or: tooManyConditions',
    ]);
    const spread = {
      and: Array.from({ length: 26 }, () => ({ status: { eq: 'idea', ne: 'ready' } })),
    };
    const found = problems({ filter: spread });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/: tooManyConditions$/);
  });
});

describe('a private field', () => {
  test('in the working perspective it is filtered and sorted like any other', () => {
    expect(
      problems(
        {
          filter: { internalNote: { startsWith: 'a' } },
          sort: [{ field: 'internalNote', direction: 'asc' }],
        },
        'working',
      ),
    ).toEqual([]);
  });

  test('in the published perspective it cannot be filtered or sorted by', () => {
    expect(
      problems({
        filter: { internalNote: { startsWith: 'a' } },
        sort: [{ field: 'internalNote', direction: 'asc' }],
      }),
    ).toEqual(['filter.internalNote: unknownField', 'sort[0].field: unknownField']);
    expect(problems({ filter: { or: [{ not: { internalNote: { null: true } } }] } })).toEqual([
      'filter.or[0].not.internalNote: unknownField',
    ]);
  });

  test('_publishedAt is a field of a query in published only, with the operators of a time (ADR 0100)', () => {
    const query = {
      filter: { _publishedAt: { gte: '2026-01-01T00:00:00.000Z' } },
      sort: [{ field: '_publishedAt', direction: 'desc' }],
    };

    expect(check(query, 'published').ok).toBe(true);
    const inWorking = JSON.stringify(check(query, 'working'));
    expect(inWorking).toContain('unknownField');
    expect(inWorking).toBe(
      JSON.stringify(
        check(
          {
            filter: { inventedName: { gte: '2026-01-01T00:00:00.000Z' } },
            sort: [{ field: 'inventedName', direction: 'desc' }],
          },
          'working',
        ),
      ).replaceAll('inventedName', '_publishedAt'),
    );
    for (const operator of ['eq', 'ne', 'in', 'null', 'contains', 'startsWith']) {
      expect(
        check({ filter: { _publishedAt: { [operator]: '2026-01-01T00:00:00.000Z' } } }, 'published')
          .ok,
      ).toBe(false);
    }
    expect(check({ filter: { _publishedAt: { gt: '2026-01-01' } } }, 'published').ok).toBe(false);
  });

  test.each(['_status', '_publishedVersion', '_published_at', '_version'])(
    'no query can name %s, in either perspective: the answer is that of a field that does not exist',
    (name) => {
      for (const perspective of ['published', 'working'] as const) {
        const answer = (asked: string) =>
          JSON.stringify(
            check(
              { filter: { [asked]: { eq: 'a' } }, sort: [{ field: asked, direction: 'asc' }] },
              perspective,
            ),
          ).replaceAll(asked, '<name>');
        expect(answer(name)).toBe(answer('inventedName'));
        expect(answer(name)).toContain('unknownField');
      }
    },
  );

  test('the answer is that of a field that does not exist, word for word', () => {
    const answer = (name: string) => {
      const checked = check({
        filter: { [name]: { eq: 'a' } },
        sort: [{ field: name, direction: 'asc' }],
      });
      return JSON.stringify(checked).replaceAll(name, '<name>');
    };
    expect(answer('internalNote')).toBe(answer('inventedName'));
  });
});

describe('a sort', () => {
  const sorted = (sort: unknown, perspective: Perspective = 'published') => {
    const checked = check({ sort }, perspective);
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    return checked.query.sort.map((key) => `${key.field.name} ${key.direction}`);
  };

  test('"id" is always the last key, in the direction of the key before it', () => {
    expect(sorted([{ field: 'title', direction: 'asc' }])).toEqual(['title asc', 'id asc']);
    expect(
      sorted([
        { field: 'status', direction: 'asc' },
        { field: 'publishedOn', direction: 'desc' },
      ]),
    ).toEqual(['status asc', 'publishedOn desc', 'id desc']);
    expect(sorted([])).toEqual(['id asc']);
  });

  test('"id" may be named, as the last key', () => {
    expect(
      sorted([
        { field: 'title', direction: 'asc' },
        { field: 'id', direction: 'desc' },
      ]),
    ).toEqual(['title asc', 'id desc']);
    expect(
      problems({
        sort: [
          { field: 'id', direction: 'asc' },
          { field: 'title', direction: 'asc' },
        ],
      }),
    ).toEqual(['sort[1].field: idNotLast']);
  });

  test('the default sort of the collection is used when the query names none', () => {
    const withDefault = {
      ...content,
      defaultSort: [{ field: 'publishedOn', direction: 'desc' as const }],
    };
    const checked = checkQuery({
      collection: withDefault,
      perspective: 'published',
      locale: 'hr',
      locales: ['hr'],
      defaultLocale: 'hr',
      input: {},
    });
    expect(checked.ok && checked.query.sort.map((key) => key.field.name)).toEqual([
      'publishedOn',
      'id',
    ]);
  });

  test('a default sort by a field the perspective does not have is a definition that did not pass the validator', () => {
    const broken = {
      ...content,
      defaultSort: [{ field: 'internalNote', direction: 'asc' as const }],
    };
    const run = (perspective: Perspective) =>
      checkQuery({
        collection: broken,
        perspective,
        locale: 'hr',
        locales: ['hr'],
        defaultLocale: 'hr',
        input: {},
      });
    expect(run('working').ok).toBe(true);
    expect(() => run('published')).toThrow(
      expect.objectContaining({ code: 'CONFIG_PRIVATE_DEFAULT_SORT' }) as Error,
    );
  });

  test.each([
    ['title', 'sort: notAList'],
    [{ field: 'title', direction: 'asc' }, 'sort: notAList'],
    [['title'], 'sort[0]: notAnObject'],
    [[{ field: 'nope', direction: 'asc' }], 'sort[0].field: unknownField'],
    [[{ field: 7, direction: 'asc' }], 'sort[0].field: unknownField'],
    [[{ field: 'toString', direction: 'asc' }], 'sort[0].field: unknownField'],
    [[{ field: 'title', direction: 'ASC' }], 'sort[0].direction: direction'],
    [[{ field: 'title' }], 'sort[0].direction: direction'],
    [[{ field: 'title', direction: 'asc', nulls: 'first' }], 'sort[0].nulls: unknownKey'],
    [
      [
        { field: 'title', direction: 'asc' },
        { field: 'title', direction: 'desc' },
      ],
      'sort[1].field: duplicateSortKey',
    ],
    [
      ['title', 'status', 'publishedOn', 'slug'].map((field) => ({ field, direction: 'asc' })),
      'sort: tooManySortKeys',
    ],
  ])('refused: %j', (sort, problem) => {
    expect(problems({ sort })).toEqual([problem]);
  });
});

describe('what a list can be sorted by', () => {
  const sortProblems = (
    collection: CollectionDefinition,
    perspective: Perspective = 'published',
  ) => {
    const checked = checkQuery({
      collection,
      perspective,
      locale: 'hr',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input: { sort: [{ field: 'sorted', direction: 'asc' }] },
    });
    return checked.ok ? [] : checked.problems.map((problem) => `${problem.path}: ${problem.rule}`);
  };
  const withSorted = (sorted: CollectionDefinition['fields'][string]): CollectionDefinition => ({
    ...content,
    fields: { sorted },
  });

  test('a text without a maxLength is not, though a filter may name it', () => {
    expect(problems({ sort: [{ field: 'content', direction: 'asc' }] })).toEqual([
      'sort[0].field: notSortable',
    ]);
    expect(problems({ filter: { content: { contains: 'a' } } })).toEqual([]);
  });

  test('the definition decides: a maxLength of at most 200', () => {
    expect(sortProblems(withSorted({ id: 'fld_aaaaaaab', type: 'text', maxLength: 200 }))).toEqual(
      [],
    );
    expect(sortProblems(withSorted({ id: 'fld_aaaaaaab', type: 'text', maxLength: 201 }))).toEqual([
      'sort[0].field: notSortable',
    ]);
    expect(sortProblems(withSorted({ id: 'fld_aaaaaaab', type: 'text' }))).toEqual([
      'sort[0].field: notSortable',
    ]);
  });

  test('a slug and an enum always are', () => {
    expect(problems({ sort: [{ field: 'slug', direction: 'asc' }] })).toEqual([]);
    const options = (value: string) => [{ value, label: { en: 'x' } }];
    expect(
      sortProblems(
        withSorted({ id: 'fld_aaaaaaab', type: 'enum', options: options('a'.repeat(200)) }),
      ),
    ).toEqual([]);
  });

  test('a private field in published is still a field that does not exist, whatever its length', () => {
    const long = withSorted({ id: 'fld_aaaaaaab', type: 'text', private: true });
    expect(sortProblems(long)).toEqual(['sort[0].field: unknownField']);
    expect(sortProblems(long, 'working')).toEqual(['sort[0].field: notSortable']);
  });

  test('a default sort by such a text is a definition that did not pass the validator', () => {
    expect(() =>
      checkQuery({
        collection: { ...content, defaultSort: [{ field: 'content', direction: 'asc' }] },
        perspective: 'published',
        locale: 'hr',
        locales: ['hr', 'en'],
        defaultLocale: 'hr',
        input: {},
      }),
    ).toThrow(/default sort/);
  });
});

describe('fallback', () => {
  const queryOf = (input: unknown, locale = 'hr') => {
    const checked = check(input, 'published', locale);
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    return checked.query;
  };

  test('is off unless the query asks for it', () => {
    expect(queryOf({}, 'en')).toMatchObject({ fallback: false, fallbackLocale: undefined });
    expect(queryOf({ fallback: false }, 'en')).toMatchObject({
      fallback: false,
      fallbackLocale: undefined,
    });
    expect(queryOf({ fallback: undefined }, 'en').fallback).toBe(false);
  });

  test('is to the default locale of the project, and to nothing when the read is in it', () => {
    expect(queryOf({ fallback: true }, 'en')).toMatchObject({
      fallback: true,
      fallbackLocale: 'hr',
    });
    expect(queryOf({ fallback: true }, 'hr')).toMatchObject({
      fallback: true,
      fallbackLocale: undefined,
    });
  });

  test.each([1, 0, 'true', 'hr', null, {}, []])(
    'is true or false, and %j is neither',
    (fallback) => {
      expect(problems({ fallback })).toEqual(['fallback: type']);
    },
  );

  test('is part of what a cursor belongs to', () => {
    expect(queryOf({ fallback: true }, 'en').fingerprint).not.toBe(queryOf({}, 'en').fingerprint);
    expect(queryOf({ fallback: true }, 'hr').fingerprint).not.toBe(queryOf({}, 'hr').fingerprint);
  });

  test('a default locale that is not a locale of the project is a fault of the program', () => {
    expect(() =>
      checkQuery({
        collection: content,
        perspective: 'published',
        locale: 'hr',
        locales: ['hr', 'en'],
        defaultLocale: 'de',
        input: {},
      }),
    ).toThrow(TypeError);
  });
});

describe('a limit', () => {
  test.each([1, 25, 100])('%i is accepted', (limit) => {
    const checked = check({ limit });
    expect(checked.ok && checked.query.limit).toBe(limit);
  });

  test.each([0, -1, 101, 1.5, '10', null, Number.POSITIVE_INFINITY, Number.NaN])(
    '%j is refused, and never lowered to the maximum',
    (limit) => {
      expect(problems({ limit })).toEqual(['limit: limit']);
    },
  );
});

describe('a refused query', () => {
  test('is VALIDATION_FAILED, with the problems and the collection', () => {
    const checked = check({ filter: { nope: { eq: 'a' } } });
    if (checked.ok) throw new Error('accepted');
    const error = queryRefused(content, checked.problems);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toEqual({ collection: 'content', problems: checked.problems });
  });

  test('a key a caller wrote is cut short and loses its control characters', () => {
    const checked = check({ filter: { [`${'k'.repeat(500)}${CONTROLS}`]: { eq: 'a' } } });
    if (checked.ok) throw new Error('accepted');
    expect(checked.problems[0]?.path).toBe(`filter.${'k'.repeat(64)}`);
    const second = check({ filter: { [`a${CONTROLS}b`]: { eq: 'a' } } });
    expect(!second.ok && second.problems[0]?.path).toBe('filter.ab');
  });
});

describe('a checked query', () => {
  test('cannot be written by hand: only the check makes one, and the compiler says so', () => {
    const accepted = check({ filter: { status: { eq: 'idea' } } });
    if (!accepted.ok) throw new Error('refused');
    const { query } = accepted;
    const field = query.fields.get('internalNote') ?? query.sort[0]?.field;
    if (field === undefined) throw new Error('no field');

    // @ts-expect-error A condition without the mark of the check is not a condition.
    const byHand: Condition = { kind: 'empty', field, isEmpty: true };
    // @ts-expect-error Nor is a group of conditions.
    const group: Condition = { kind: 'and', conditions: [] };
    const { filter, sort, limit, perspective, locale, fields } = query;
    // @ts-expect-error Nor a query copied field by field: the mark is not among them.
    const copied: CheckedQuery = { filter, sort, limit, perspective, locale, fields };
    // What the check returned is one, also after a spread.
    const kept: CheckedQuery = { ...query, limit: 5 };

    expect([byHand, group, copied, kept]).toHaveLength(4);
  });

  test('the mark does not show in what is serialized', () => {
    const accepted = check({ filter: { status: { eq: 'idea' } } });
    expect(JSON.stringify(accepted)).not.toContain('checked');
  });
});

describe('whatever is sent', () => {
  const SECRET = 'S3CR3T-VALUE';
  const anything = fc.letrec((tie) => ({
    value: fc.oneof(
      { depthSize: 'small' },
      fc.constant(SECRET),
      fc.constant(`${SECRET}' or 1=1 --`),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.array(tie('value'), { maxLength: 4 }),
      fc.dictionary(
        fc.constantFrom(
          'filter',
          'sort',
          'limit',
          'and',
          'or',
          'not',
          'eq',
          'ne',
          'in',
          'contains',
          'startsWith',
          'null',
          'lt',
          'gte',
          'field',
          'direction',
          'title',
          'content',
          'slug',
          'status',
          'publishedOn',
          'id',
          '_createdAt',
          'internalNote',
          'nope',
          'constructor',
          'toString',
        ),
        tie('value'),
        { maxKeys: 4 },
      ),
    ),
  })).value;

  test('the check never throws, and a problem never repeats a value', () => {
    let refused = 0;
    let accepted = 0;
    fc.assert(
      fc.property(
        anything,
        fc.constantFrom<Perspective>('working', 'published'),
        (input, perspective) => {
          const checked = check(input, perspective);
          if (checked.ok) accepted += 1;
          else {
            refused += 1;
            expect(JSON.stringify(checked.problems)).not.toContain(SECRET);
            expect(checked.problems.length).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 3000 },
    );
    expect(refused).toBeGreaterThan(100);
    expect(accepted).toBeGreaterThan(20);
  });

  /** Filters that are well formed, over fields that exist, are private, or do not exist. */
  const leaf = fc.constantFrom<Record<string, unknown>>(
    { title: { contains: 'kava' } },
    { content: { eq: 'content' } },
    { slug: { startsWith: 'a' } },
    { status: { in: ['idea', 'ready'] } },
    { publishedOn: { gte: '2026-01-01' } },
    { id: { eq: ID } },
    { internalNote: { startsWith: 'a' } },
    { internalNote: { null: false } },
    { inventedName: { eq: 'a' } },
  );
  const wellFormed = fc.letrec<{ filter: Record<string, unknown> }>((tie) => ({
    filter: fc.oneof(
      { maxDepth: 3 },
      leaf,
      fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((list) => ({ and: list })),
      fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((list) => ({ or: list })),
      tie('filter').map((inner) => ({ not: inner })),
    ),
  })).filter;
  const sortField = fc.constantFrom(
    'title',
    'content',
    'status',
    'publishedOn',
    'internalNote',
    'inventedName',
  );

  test('in published a query is accepted exactly when it names no private and no unknown field, anywhere', () => {
    let accepted = 0;
    let refused = 0;
    fc.assert(
      fc.property(wellFormed, fc.option(sortField, { nil: undefined }), (filter, sort) => {
        const input = {
          filter,
          ...(sort === undefined ? {} : { sort: [{ field: sort, direction: 'asc' }] }),
        };
        const text = JSON.stringify(input);
        const namesHidden = text.includes('internalNote') || text.includes('inventedName');
        // "content" has no maxLength: a filter may name it, a sort may not (ADR 0081).
        const sortsByLongText = sort === 'content';
        const published = check(input, 'published');
        expect(published.ok).toBe(!namesHidden && !sortsByLongText);
        // In the working perspective only the invented field is unknown.
        expect(check(input, 'working').ok).toBe(!text.includes('inventedName') && !sortsByLongText);
        if (published.ok) {
          accepted += 1;
          expect(published.query.sort.at(-1)?.field.name).toBe('id');
          expect(published.query.fields.has('internalNote')).toBe(false);
        } else {
          refused += 1;
          expect(
            published.problems.every(
              (problem) =>
                problem.rule === 'unknownField' ||
                (sortsByLongText && problem.rule === 'notSortable'),
            ),
          ).toBe(true);
        }
      }),
      { numRuns: 2000 },
    );
    expect(accepted).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
  });
});
