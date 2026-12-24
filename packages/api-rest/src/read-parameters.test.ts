import { describe, expect, test } from 'vitest';

import {
  MAX_FILTER_LENGTH,
  MAX_SORT_LENGTH,
  readFromBody,
  readFromUrl,
  type Refuse,
  versionOf,
} from './read-parameters.ts';

/** A value that must never be repeated in a refusal. */
const MARKER = 'MARKER-41c7';

class Refused extends Error {
  readonly parts: readonly [number, string, string];
  constructor(status: number, path: string, rule: string, message: string) {
    super(message);
    this.parts = [status, path, rule];
  }
}
const refuse: Refuse = (status, path, rule, message) => new Refused(status, path, rule, message);

function refusal(action: () => unknown): readonly [number, string, string] {
  try {
    action();
  } catch (error) {
    if (error instanceof Refused) {
      expect(error.message).not.toContain(MARKER);
      return error.parts;
    }
    throw error;
  }
  throw new Error('Expected a refusal.');
}

describe('the parameters of a GET (ADR 0099)', () => {
  test('nothing asked is an empty query and no locale', () => {
    expect(readFromUrl({}, refuse)).toEqual({ locale: undefined, query: {} });
  });

  test('the object the framework parses a query string into is read, whatever its prototype', () => {
    // fast-querystring, which Fastify uses, builds its result this way.
    const Empty = function Empty() {
      // A constructor with a prototype of its own and nothing else.
    } as unknown as new () => Record<string, unknown>;
    Empty.prototype = Object.create(null) as object;
    const parsed = new Empty();
    parsed['limit'] = '2';
    parsed['perspective'] = 'published';

    expect(refusal(() => readFromUrl(parsed, refuse))).toEqual([400, 'query', 'unknown']);
    delete parsed['perspective'];
    expect(readFromUrl(parsed, refuse).query).toEqual({ limit: 2 });
  });

  test.each([undefined, null, 'limit=2', ['limit'], 42])(
    'a query that is no object is a mistake of the program, never "no parameters": %j',
    (query) => {
      expect(() => readFromUrl(query, refuse)).toThrow(TypeError);
    },
  );

  test('every parameter becomes the part of the query the data layer takes', () => {
    expect(
      readFromUrl(
        {
          locale: 'en',
          fallback: 'true',
          filter: '{"title":{"contains":"a"},"or":[{"status":{"eq":"ready"}}]}',
          sort: '-publishedOn,title',
          limit: '25',
          after: 'abc',
        },
        refuse,
      ),
    ).toEqual({
      locale: 'en',
      query: {
        fallback: true,
        filter: { title: { contains: 'a' }, or: [{ status: { eq: 'ready' } }] },
        sort: [
          { field: 'publishedOn', direction: 'desc' },
          { field: 'title', direction: 'asc' },
        ],
        limit: 25,
        after: 'abc',
      },
    });
  });

  test('the locale is passed on as it was sent: the context chooses, not this code', () => {
    expect(readFromUrl({ locale: 'hr"; drop table x' }, refuse).locale).toBe('hr"; drop table x');
  });

  test.each([
    'perspective',
    'draft',
    'drafts',
    'published',
    'status',
    'preview',
    'working',
    'fields',
    '_',
    'utm_source',
    MARKER,
  ])('the parameter %j does not exist, and its name is not repeated', (name) => {
    expect(refusal(() => readFromUrl({ [name]: 'true' }, refuse))).toEqual([
      400,
      'query',
      'unknown',
    ]);
  });

  test.each(['locale', 'fallback', 'filter', 'sort', 'limit', 'after'])(
    '%s given twice is refused: nothing is merged and neither is chosen',
    (name) => {
      expect(refusal(() => readFromUrl({ [name]: ['hr', MARKER] }, refuse))).toEqual([
        400,
        `query.${name}`,
        'repeated',
      ]);
    },
  );

  test.each(['false', '1', 'TRUE', '', 'yes'])('fallback=%j is refused', (value) => {
    expect(refusal(() => readFromUrl({ fallback: value }, refuse))).toEqual([
      400,
      'query.fallback',
      'value',
    ]);
  });

  describe('filter', () => {
    test('its length is checked before it is parsed', () => {
      const atLimit = `{"title":{"eq":"${'a'.repeat(MAX_FILTER_LENGTH - 19)}"}}`;
      expect(atLimit).toHaveLength(MAX_FILTER_LENGTH);
      expect(readFromUrl({ filter: atLimit }, refuse).query['filter']).toBeTypeOf('object');

      // No JSON at all: were it parsed first, the rule would be "json".
      expect(
        refusal(() => readFromUrl({ filter: `${MARKER}${'{'.repeat(MAX_FILTER_LENGTH)}` }, refuse)),
      ).toEqual([400, 'query.filter', 'size']);
    });

    test.each([
      `{"title": ${MARKER}}`,
      '',
      '{',
      "{'title':1}",
      '{"__proto__":{"isAdmin":true}',
      "{'constructor':{'prototype':{}}}",
    ])('%s is refused as no JSON, and nothing of it is repeated', (filter) => {
      expect(refusal(() => readFromUrl({ filter }, refuse))).toEqual([400, 'query.filter', 'json']);
      expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
    });

    test.each([
      '{"__proto__":{"isAdmin":true}}',
      '{"title":{"__proto__":{"eq":"x"}}}',
      '{"constructor":{"prototype":{"isAdmin":true}}}',
      '{"or":[{"constructor":{"prototype":{}}}]}',
    ])(
      '%s is JSON with a key that is never accepted, and the answer says so and names no key (ADR 0179)',
      (filter) => {
        let message = '';
        const said: typeof refuse = (status, path, rule, text) => {
          message = text;
          return refuse(status, path, rule, text);
        };
        expect(refusal(() => readFromUrl({ filter }, said))).toEqual([
          400,
          'query.filter',
          'forbiddenKey',
        ]);
        expect(message).toBe('The filter holds a key that is never accepted.');
        expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
      },
    );

    test.each([
      ['{"views":{"eq":1e400}}', 'number'],
      ['{"views":{"eq":9007199254740993}}', 'number'],
      ['{"views":{"in":[1,1.0000000000000001]}}', 'number'],
      ['{"views":{"eq":0.30000000000000001}}', 'number'],
      ['['.repeat(33) + ']'.repeat(33), 'depth'],
      ['{"and":['.repeat(17) + '1' + ']}'.repeat(17), 'depth'],
      [']'.repeat(1000) + '['.repeat(1000), 'depth'],
    ])(
      'the text is scanned as that of a body is (ADR 0178): %s is refused by the rule %s',
      (filter, rule) => {
        expect(refusal(() => readFromUrl({ filter }, refuse))).toEqual([400, 'query.filter', rule]);
      },
    );

    test('a refusal of a number names the rule and nothing of the number', () => {
      try {
        readFromUrl({ filter: '{"views":{"eq":9007199254740993}}' }, refuse);
        throw new Error('Expected a refusal.');
      } catch (error) {
        expect((error as Error).message).not.toMatch(/9007|views/);
      }
    });

    test.each([
      '{"views":{"eq":-0}}',
      '{"views":{"in":[1e2,0.10,0.1]}}',
      '{"title":{"eq":"1e400 [[[["}}',
    ])(
      'a number that is read back as written, and whatever is inside a string, passes: %s',
      (filter) => {
        expect(readFromUrl({ filter }, refuse).query).toEqual({
          filter: JSON.parse(filter) as unknown,
        });
      },
    );

    test.each(['null', '42', '"text"', '[]', 'true'])(
      'JSON that is no filter (%s) is passed on: the data layer says what a filter is',
      (filter) => {
        expect(readFromUrl({ filter }, refuse).query).toEqual({
          filter: JSON.parse(filter) as unknown,
        });
      },
    );
  });

  describe('sort', () => {
    test.each([
      ['title', [{ field: 'title', direction: 'asc' }]],
      ['-title', [{ field: 'title', direction: 'desc' }]],
      ['--title', [{ field: '-title', direction: 'desc' }]],
      ['', [{ field: '', direction: 'asc' }]],
      [
        'title,,id',
        [
          { field: 'title', direction: 'asc' },
          { field: '', direction: 'asc' },
          { field: 'id', direction: 'asc' },
        ],
      ],
      [' title', [{ field: ' title', direction: 'asc' }]],
      ['title;drop', [{ field: 'title;drop', direction: 'asc' }]],
    ])(
      '%j is split and nothing more: what a field is, the data layer decides',
      (sort, expected) => {
        expect(readFromUrl({ sort }, refuse).query['sort']).toEqual(expected);
      },
    );

    test('a sort longer than the limit is refused before it is split', () => {
      expect(refusal(() => readFromUrl({ sort: ','.repeat(MAX_SORT_LENGTH + 1) }, refuse))).toEqual(
        [400, 'query.sort', 'size'],
      );
    });
  });

  test.each([
    ['1', 1],
    ['100', 100],
    ['101', 101],
    ['999999999', 999_999_999],
  ])('limit=%s is the number', (limit, expected) => {
    expect(readFromUrl({ limit }, refuse).query['limit']).toBe(expected);
  });

  test.each(['0', '-1', '1.5', '1e2', '0x10', ' 5', '05', '', 'ten', '9999999999', 'Infinity'])(
    'limit=%j is no whole number and is passed on as text, which the data layer refuses',
    (limit) => {
      expect(readFromUrl({ limit }, refuse).query['limit']).toBe(limit);
    },
  );

  describe('one document', () => {
    test('takes a locale and fallback', () => {
      expect(readFromUrl({ locale: 'en', fallback: 'true' }, refuse, 'document')).toEqual({
        locale: 'en',
        query: { fallback: true },
      });
    });

    test.each(['filter', 'sort', 'limit', 'after'])('and not %s', (name) => {
      expect(refusal(() => readFromUrl({ [name]: 'x' }, refuse, 'document'))).toEqual([
        400,
        'query',
        'unknown',
      ]);
    });
  });
});

describe('the body of a search (ADR 0099)', () => {
  test('has the same members, filter and sort as the values the data layer takes', () => {
    const body = {
      locale: 'en',
      fallback: true,
      filter: { title: { contains: 'a' } },
      sort: [{ field: 'title', direction: 'asc' }],
      limit: 10,
      after: 'abc',
    };

    const { locale, ...query } = body;
    expect(readFromBody(body, refuse)).toEqual({ locale, query });
  });

  test('nothing in it is converted or judged here', () => {
    expect(
      readFromBody({ locale: 42, limit: '10', fallback: 'true', sort: 'title' }, refuse),
    ).toEqual({
      locale: 42,
      query: { limit: '10', fallback: 'true', sort: 'title' },
    });
  });

  test.each([null, undefined, [], [{}], 'text', 42, true, new Date(0)])(
    'a body that is no object is refused: %j',
    (body) => {
      expect(refusal(() => readFromBody(body, refuse))).toEqual([400, 'body', 'notAnObject']);
    },
  );

  test.each(['perspective', 'draft', 'query', 'where', MARKER])(
    'the member %j does not exist, and its name is not repeated',
    (name) => {
      expect(refusal(() => readFromBody({ [name]: 1 }, refuse))).toEqual([400, 'body', 'unknown']);
    },
  );
});

describe('a write (ADR 0099)', () => {
  test('takes a locale in its URL and nothing else', () => {
    expect(readFromUrl({ locale: 'en' }, refuse, 'write')).toEqual({ locale: 'en', query: {} });
  });

  test.each(['fallback', 'filter', 'sort', 'limit', 'after', 'version', 'force', 'publish'])(
    'and not %s',
    (name) => {
      expect(refusal(() => readFromUrl({ [name]: 'true' }, refuse, 'write'))).toEqual([
        400,
        'query',
        'unknown',
      ]);
    },
  );
});

describe('the version in If-Match (ADR 0099)', () => {
  test.each([
    ['"1"', 1],
    ['"42"', 42],
    ['"2147483647"', 2_147_483_647],
    // Larger than a version can be: the data layer says so, with its own rule.
    ['"9999999999"', 9_999_999_999],
  ])('%s is the version %d', (header, version) => {
    expect(versionOf(header, refuse)).toBe(version);
  });

  test('without the header the answer is 428', () => {
    expect(refusal(() => versionOf(undefined, refuse))).toEqual([
      428,
      'headers.if-match',
      'required',
    ]);
  });

  test.each([
    '*',
    '"1", "2"',
    '"1","2"',
    'W/"1"',
    '1',
    '""',
    '"0"',
    '"01"',
    '"-1"',
    '"1.0"',
    '"1e3"',
    '" 1"',
    '"1" ',
    ' "1"',
    "'1'",
    '"abc"',
    `"${MARKER}"`,
    '"99999999999"',
    '',
  ])('%j is not one strong tag of a version: 400, and it is not repeated', (header) => {
    expect(refusal(() => versionOf(header, refuse))).toEqual([400, 'headers.if-match', 'format']);
  });

  test('a header that arrived as a list is refused', () => {
    expect(refusal(() => versionOf(['"1"', '"1"'], refuse))).toEqual([
      400,
      'headers.if-match',
      'format',
    ]);
  });
});
