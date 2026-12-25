import fc from 'fast-check';
import { Kysely, PostgresDialect } from 'kysely';
import { describe, expect, test } from 'vitest';

import type { Perspective } from '../../schema/infer-document.ts';
import { samples } from '../../testing/collections/samples/collection.ts';
import type { AdminHandle, DeliveryHandle, Tables } from '../database.ts';
import { publishedContext, type RequestContext, workingContext } from '../request-context.ts';
import { checkQuery } from './check-query.ts';
import { writeCursor } from './cursor.ts';
import { buildSelect, escapedForLike } from './read-documents.ts';
import { schemaOf } from './readable-fields.ts';
import { acceptableQuery, AN_ID, content } from './testing/reading-fixtures.ts';

// The statement of a read, without a database: what it selects, where the
// values go, and above all which schema every table of it is in (plan
// repository, ADR 0073).

/** A handle that builds statements and can run none. */
const unconnected = new Kysely<Tables>({
  dialect: new PostgresDialect({ pool: () => Promise.reject(new Error('No database here.')) }),
});

const base = {
  actor: { kind: 'system' },
  locale: 'hr',
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;
const working = workingContext({ ...base, database: unconnected as AdminHandle });
const published = publishedContext({ ...base, database: unconnected as DeliveryHandle });
const contextOf = (perspective: Perspective, locale = 'hr'): RequestContext =>
  locale === 'hr'
    ? perspective === 'working'
      ? working
      : published
    : perspective === 'working'
      ? workingContext({ ...base, locale, database: unconnected as AdminHandle })
      : publishedContext({ ...base, locale, database: unconnected as DeliveryHandle });

function compiled(perspective: Perspective, input: unknown, locale = 'hr') {
  const context = contextOf(perspective, locale);
  const checked = checkQuery({
    collection: content,
    perspective,
    locale: context.locale,
    locales: context.locales,
    defaultLocale: context.defaultLocale,
    input,
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return buildSelect(context, content, checked.query).compile();
}

/** Every identifier of a statement that can carry a schema: tables, and the aliases columns are read through. */
function schemables(node: unknown, found: { schema?: string; name: string }[] = []) {
  if (Array.isArray(node)) {
    for (const item of node) schemables(item, found);
  } else if (typeof node === 'object' && node !== null) {
    const record = node as Record<string, unknown>;
    if (record['kind'] === 'SchemableIdentifierNode') {
      const schema = record['schema'] as { name: string } | undefined;
      const identifier = record['identifier'] as { name: string };
      found.push({
        ...(schema === undefined ? {} : { schema: schema.name }),
        name: identifier.name,
      });
    }
    for (const value of Object.values(record)) schemables(value, found);
  }
  return found;
}

describe('the statement of a read', () => {
  test('in the published perspective, word for word', () => {
    const statement = compiled('published', {
      filter: { title: { contains: '50%' }, status: { ne: 'idea' }, content: { null: true } },
      sort: [{ field: 'title', direction: 'asc' }],
      limit: 10,
    });
    expect(statement.sql).toBe(
      [
        'select "m"."id" as "id",',
        `pg_catalog.to_char("m"."_created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "_created_at",`,
        // When it was published, and no counter of versions (ADR 0088). A field of the query here (ADR 0100).
        `pg_catalog.to_char("m"."_published_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "_published_at",`,
        `pg_catalog.to_char("m"."_updated_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "_updated_at",`,
        '"m"."content" as "content",',
        `pg_catalog.to_char("m"."published_on", 'YYYY-MM-DD') as "published_on",`,
        '"m"."status" as "status",',
        '"l"."slug" as "slug",',
        '"l"."title" as "title"',
        'from "published"."content" as "m"',
        'left join "published"."content__locales" as "l" on "l"."_document_id" = "m"."id" and "l"."_locale" = $1',
        'where (("l"."title" COLLATE "hr-x-icu") ILIKE $2 ESCAPE $3',
        'and "m"."status" IS DISTINCT FROM $4',
        'and ("m"."content" IS NULL OR "m"."content" = $5))',
        'order by "l"."title" COLLATE "hr-x-icu" asc nulls last, "m"."id" asc nulls last',
        'limit $6',
      ].join(' '),
    );
    // Everything a caller sent is a parameter: the pattern, its escape character and the limit too.
    // The limit is one more than the page: the row that says there is a next page.
    expect(statement.parameters).toEqual(['hr', '%50\\%%', '\\', 'idea', '', 11]);
  });

  test('the working perspective reads the private field and the version, from "content"', () => {
    const statement = compiled('working', {});
    expect(statement.sql).toContain('"m"."internal_note" as "internal_note"');
    expect(statement.sql).toContain('"m"."_version" as "_version"');
    // What the status is derived from (ADR 0084), and the time formatted by the database.
    expect(statement.sql).toContain('"m"."_published_version" as "_published_version"');
    expect(statement.sql).toContain(
      `pg_catalog.to_char("m"."_published_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "_published_at"`,
    );
    expect(statement.sql).toContain('from "content"."content" as "m"');
    // No key of the default order can be empty, so none says where empty values go (ADR 0112).
    expect(statement.sql).toMatch(/order by "m"\."_created_at" desc, "m"\."id" desc limit/);
  });

  test('the published perspective selects no private field and no version', () => {
    const statement = compiled('published', {});
    expect(statement.sql).not.toContain('internal_note');
    expect(statement.sql).not.toContain('_version');
  });

  test('a slug and an option are ordered by code point, a date and a time as they are', () => {
    const statement = compiled('published', {
      sort: [
        { field: 'slug', direction: 'desc' },
        { field: 'status', direction: 'asc' },
        { field: 'publishedOn', direction: 'desc' },
      ],
    });
    expect(statement.sql).toContain(
      // No collation is named: the columns are declared "C" (ADR 0112).
      'order by "l"."slug" desc nulls last, "m"."status" asc nulls last, "m"."published_on" desc nulls last, "m"."id" desc nulls last',
    );
  });

  test('the collation is that of the locale of the request', () => {
    const checked = checkQuery({
      collection: content,
      perspective: 'published',
      locale: 'en',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input: { sort: [{ field: 'title', direction: 'asc' }] },
    });
    if (!checked.ok) throw new Error('refused');
    const statement = buildSelect(
      publishedContext({ ...base, locale: 'en', database: unconnected as DeliveryHandle }),
      content,
      checked.query,
    ).compile();
    expect(statement.sql).toContain('order by "l"."title" COLLATE "en-x-icu" asc');
    expect(statement.parameters[0]).toBe('en');
  });

  test.each([
    ['100%', '100\\%'],
    ['a_b', 'a\\_b'],
    ['back\\slash', 'back\\\\slash'],
    ['\\%_', '\\\\\\%\\_'],
    ['plain', 'plain'],
  ])('the three special characters of LIKE are escaped: %j', (value, escaped) => {
    expect(escapedForLike(value)).toBe(escaped);
  });

  test('no value of a filter is in the text of the statement', () => {
    const marker = "x' OR 1=1 --";
    const statement = compiled('published', {
      filter: {
        or: [
          { title: { eq: marker } },
          { title: { contains: marker } },
          { content: { in: [marker] } },
          { slug: { startsWith: marker } },
        ],
      },
    });
    expect(statement.sql).not.toContain('1=1');
    expect(statement.parameters.filter((value) => String(value).includes('1=1'))).toHaveLength(4);
  });
});

describe('a read with fallback', () => {
  const statement = compiled(
    'published',
    {
      fallback: true,
      filter: { title: { contains: 'tea' }, slug: { null: true } },
      sort: [{ field: 'title', direction: 'asc' }],
    },
    'en',
  );

  test('joins the row of the default locale, in the schema of the perspective', () => {
    expect(statement.sql).toMatch(
      /left join "published"\."content__locales" as "l" on "l"\."_document_id" = "m"\."id" and "l"\."_locale" = \$\d+ left join "published"\."content__locales" as "d" on "d"\."_document_id" = "m"\."id" and "d"\."_locale" = \$\d+/,
    );
    expect(statement.parameters).toContain('en');
    expect(statement.parameters).toContain('hr');
  });

  test('uses one expression for a localized field: selected, filtered and sorted', () => {
    const title = /COALESCE\(NULLIF\("l"\."title", \$\d+\), "d"\."title"\)/;
    expect(statement.sql).toMatch(new RegExp(`${title.source} as "title"`));
    expect(statement.sql).toMatch(new RegExp(`\\(${title.source} COLLATE "en-x-icu"\\) ILIKE`));
    expect(statement.sql).toMatch(
      new RegExp(`order by ${title.source} COLLATE "en-x-icu" asc nulls last`),
    );
    expect(statement.sql).toMatch(/COALESCE\(NULLIF\("l"\."slug", \$\d+\), "d"\."slug"\) IS NULL/);
    // No localized column is read on its own.
    expect(statement.sql.replaceAll(/NULLIF\("l"\."(title|slug)"/g, '')).not.toMatch(
      /"l"\."(title|slug)"/,
    );
    // What is not localized is read as it is.
    expect(statement.sql).toContain('"m"."content" as "content"');
  });

  test('in the default locale there is nothing to fall back to, and no second join', () => {
    const inDefault = compiled('published', {
      fallback: true,
      sort: [{ field: 'title', direction: 'asc' }],
    });
    expect(inDefault.sql).not.toContain('COALESCE');
    expect(inDefault.sql).not.toContain('as "d"');
    const without = compiled('published', { sort: [{ field: 'title', direction: 'asc' }] }, 'en');
    expect(without.sql).not.toContain('COALESCE');
    expect(without.sql).not.toContain('as "d"');
  });

  test('a context with another default locale than the query fell back to is refused', () => {
    const checked = checkQuery({
      collection: content,
      perspective: 'published',
      locale: 'en',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input: { fallback: true },
    });
    if (!checked.ok) throw new Error('refused');
    const other = publishedContext({
      ...base,
      locale: 'en',
      defaultLocale: 'en',
      database: unconnected as DeliveryHandle,
    });
    expect(() => buildSelect(other, content, checked.query)).toThrow(TypeError);
  });
});

describe('the schema of every table of a statement', () => {
  test.each<[Perspective, string]>([
    ['working', 'hr'],
    ['published', 'hr'],
    ['working', 'en'],
    ['published', 'en'],
  ])(
    'a read of %s in %s touches the schema of its perspective and no other, whatever is asked',
    (perspective, locale) => {
      const expected = schemaOf(perspective);
      let withJoin = 0;
      fc.assert(
        fc.property(acceptableQuery(perspective), (input) => {
          const statement = compiled(perspective, input, locale);
          const identifiers = schemables(statement.query);
          const tables = identifiers.filter((identifier) => identifier.schema !== undefined);
          // The two tables of the collection, in the schema of the perspective.
          expect(tables.length).toBeGreaterThan(0);
          for (const table of tables) {
            expect(table.schema).toBe(expected);
            expect(['content', 'content__locales']).toContain(table.name);
          }
          if (tables.length >= 2) withJoin += 1;
          // With fallback, the locale table a second time, in the same schema.
          expect(tables.length).toBe(
            locale !== 'hr' && (input as { fallback?: boolean }).fallback === true ? 3 : 2,
          );
          // Everything else is read through the three aliases, never through a table by name.
          for (const identifier of identifiers) {
            if (identifier.schema === undefined) expect(['m', 'l', 'd']).toContain(identifier.name);
          }
          // In the text: no reference qualified with another schema. The
          // field and the collection named "content" are there, as names.
          const other = expected === 'content' ? '"published".' : '"content".';
          expect(statement.sql).not.toContain(other);
          expect(statement.sql).not.toContain('"cms".');
          expect(statement.sql).toContain('"m"."content"');
        }),
        { numRuns: 1000 },
      );
      expect(withJoin).toBe(1000);
    },
  );
});

describe('the rows after a cursor', () => {
  const sort = [
    { field: 'title', direction: 'asc' },
    { field: 'publishedOn', direction: 'desc' },
  ];
  function after(perspective: Perspective, values: (string | null)[], more: object = {}) {
    const first = checkQuery({
      collection: content,
      perspective,
      locale: 'hr',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input: { sort },
    });
    if (!first.ok) throw new Error('refused');
    const cursor = writeCursor({ values, id: AN_ID }, first.query.fingerprint, first.query.sort);
    return compiled(perspective, { sort, after: cursor, ...more });
  }
  const tail = (sql: string) => sql.slice(sql.indexOf(' where ') + 7, sql.indexOf(' order by '));

  test('are compared with the expressions of the order, key by key, and "no value" comes last', () => {
    const statement = after('published', ['Čaj', '2026-03-01']);
    expect(tail(statement.sql)).toBe(
      [
        '(("l"."title" COLLATE "hr-x-icu" > $2 OR "l"."title" IS NULL)',
        'or ("l"."title" COLLATE "hr-x-icu" = $3 and ("m"."published_on" < $4 OR "m"."published_on" IS NULL))',
        'or ("l"."title" COLLATE "hr-x-icu" = $5 and "m"."published_on" = $6 and "m"."id" < $7))',
      ].join(' '),
    );
    expect(statement.sql).toContain(
      'order by "l"."title" COLLATE "hr-x-icu" asc nulls last, "m"."published_on" desc nulls last, "m"."id" desc nulls last',
    );
    // Every value of the cursor is a parameter.
    expect(statement.parameters).toEqual([
      'hr',
      'Čaj',
      'Čaj',
      '2026-03-01',
      'Čaj',
      '2026-03-01',
      AN_ID,
      26,
    ]);
  });

  test('after a row without a value in a key, only rows that have none in it either', () => {
    expect(tail(after('published', ['Čaj', null]).sql)).toBe(
      '(("l"."title" COLLATE "hr-x-icu" > $2 OR "l"."title" IS NULL) or ("l"."title" COLLATE "hr-x-icu" = $3 and "m"."published_on" IS NULL and "m"."id" < $4))',
    );
    expect(tail(after('published', [null, null]).sql)).toBe(
      '("l"."title" IS NULL and "m"."published_on" IS NULL and "m"."id" < $2)',
    );
  });

  describe('when no key of the order can be empty (ADR 0112)', () => {
    function afterTimes(perspective: Perspective, sorted: object[], values: string[]) {
      const first = checkQuery({
        collection: content,
        perspective,
        locale: 'hr',
        locales: ['hr', 'en'],
        defaultLocale: 'hr',
        input: { sort: sorted },
      });
      if (!first.ok) throw new Error(JSON.stringify(first.problems));
      const cursor = writeCursor({ values, id: AN_ID }, first.query.fingerprint, first.query.sort);
      return compiled(perspective, { sort: sorted, after: cursor });
    }
    const A_TIME = '2026-03-01T10:00:00.000Z';

    test('the position is one row comparison and the order says nothing of empty values', () => {
      const newest = afterTimes(
        'published',
        [{ field: '_publishedAt', direction: 'desc' }],
        [A_TIME],
      );
      expect(tail(newest.sql)).toBe('("m"."_published_at", "m"."id") < ($2, $3)');
      expect(newest.sql).toContain('order by "m"."_published_at" desc, "m"."id" desc limit');
      expect(newest.parameters).toEqual(['hr', A_TIME, AN_ID, 26]);

      const oldest = afterTimes('working', [{ field: '_createdAt', direction: 'asc' }], [A_TIME]);
      expect(tail(oldest.sql)).toBe('("m"."_created_at", "m"."id") > ($2, $3)');
      expect(oldest.sql).toContain('order by "m"."_created_at" asc, "m"."id" asc limit');
    });

    test('keys that run in different directions are compared key by key, still without empty values', () => {
      const statement = afterTimes(
        'working',
        [
          { field: '_createdAt', direction: 'asc' },
          { field: '_updatedAt', direction: 'desc' },
        ],
        [A_TIME, A_TIME],
      );
      expect(tail(statement.sql)).toBe(
        [
          '("m"."_created_at" > $2',
          'or ("m"."_created_at" = $3 and "m"."_updated_at" < $4)',
          'or ("m"."_created_at" = $5 and "m"."_updated_at" = $6 and "m"."id" < $7))',
        ].join(' '),
      );
      expect(statement.sql).toContain(
        'order by "m"."_created_at" asc, "m"."_updated_at" desc, "m"."id" desc limit',
      );
    });

    test('one key that can be empty puts empty values last on every key, the id too', () => {
      const statement = compiled('published', {
        sort: [
          { field: '_publishedAt', direction: 'desc' },
          { field: 'status', direction: 'desc' },
        ],
      });
      expect(statement.sql).toContain(
        'order by "m"."_published_at" desc nulls last, "m"."status" desc nulls last, "m"."id" desc nulls last',
      );
    });
  });

  test('a cursor by a slug and an option is compared without a collation, as the order is', () => {
    const sorted = [
      { field: 'slug', direction: 'asc' },
      { field: 'status', direction: 'desc' },
    ];
    const first = checkQuery({
      collection: content,
      perspective: 'published',
      locale: 'hr',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input: { sort: sorted },
    });
    if (!first.ok) throw new Error('refused');
    const cursor = writeCursor(
      { values: ['caj', 'ready'], id: AN_ID },
      first.query.fingerprint,
      first.query.sort,
    );
    const statement = compiled('published', { sort: sorted, after: cursor });
    expect(statement.sql).not.toContain('COLLATE');
    expect(tail(statement.sql)).toBe(
      [
        '(("l"."slug" > $2 OR "l"."slug" IS NULL)',
        'or ("l"."slug" = $3 and ("m"."status" < $4 OR "m"."status" IS NULL))',
        'or ("l"."slug" = $5 and "m"."status" = $6 and "m"."id" < $7))',
      ].join(' '),
    );
  });

  test('are also held to the filter', () => {
    const statement = after('published', ['Čaj', null], {
      filter: { status: { eq: 'ready' } },
      limit: 2,
    });
    expect(tail(statement.sql).startsWith('"m"."status" = $2 and (("l"."title"')).toBe(true);
    expect(statement.parameters.at(-1)).toBe(3);
  });

  test('a value of a cursor that is SQL is a value, and the schema is still that of the perspective', () => {
    const marker = "x' OR 1=1 --";
    for (const perspective of ['working', 'published'] as const) {
      const statement = after(perspective, [marker, null]);
      expect(statement.sql).not.toContain('1=1');
      const tables = schemables(statement.query).filter(
        (identifier) => identifier.schema !== undefined,
      );
      expect(new Set(tables.map((table) => table.schema))).toEqual(
        new Set([schemaOf(perspective)]),
      );
    }
  });
});

describe('the collation of a statement', () => {
  test('comes from the list of locales: a context altered after it was made is refused', () => {
    const checked = checkQuery({
      collection: content,
      perspective: 'published',
      locale: 'hr',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input: { sort: [{ field: 'title', direction: 'asc' }] },
    });
    if (!checked.ok) throw new Error('refused');
    // A spread keeps the mark of the factory. The read does not rely on it.
    for (const altered of [
      { ...published, locale: 'de' },
      { ...published, locale: 'en' },
      { ...published, locales: ['en'] },
    ]) {
      expect(() => buildSelect(altered, content, checked.query)).toThrow(TypeError);
    }
  });
});

describe('a decimal and an amount of money in a statement (ADR 0165, 0168)', () => {
  // The collection with a field of every type: "weight" is numeric(6,2).
  // It has a localized field, so the first parameter of every statement is
  // the locale of the join.
  function statement(perspective: Perspective, input: Record<string, unknown>, at?: string) {
    const check = (asked: unknown) => {
      const checked = checkQuery({
        collection: samples,
        perspective,
        locale: 'hr',
        locales: ['hr', 'en'],
        defaultLocale: 'hr',
        input: asked,
      });
      if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
      return checked.query;
    };
    const first = check(input);
    const query =
      at === undefined
        ? first
        : check({
            ...input,
            after: writeCursor({ values: [at], id: AN_ID }, first.fingerprint, first.sort),
          });
    return buildSelect(contextOf(perspective), samples, query).compile();
  }

  test('the column is read as text by a cast of the statement, in both perspectives: the driver is not asked', () => {
    for (const perspective of ['working', 'published'] as const) {
      const { sql } = statement(perspective, {});
      expect(sql).toContain('CAST("m"."weight" AS text) as "weight"');
      expect(sql).toContain('CAST("m"."ratio" AS text) as "ratio"');
      expect(sql).not.toMatch(/, "m"\."(weight|ratio)" as /);
    }
  });

  test('a value of a filter is a parameter of text that the statement casts, with every operator', () => {
    const { sql, parameters } = statement('published', {
      filter: {
        and: [
          { weight: { eq: '2.50' } },
          { weight: { ne: '2.51' } },
          { weight: { gte: '-1.50' } },
          { weight: { lt: '10.00' } },
          { weight: { in: ['2.50', '9.99'] } },
        ],
      },
    });

    expect(sql).toContain('"m"."weight" = CAST($2 AS numeric)');
    expect(sql).toContain('"m"."weight" IS DISTINCT FROM CAST($3 AS numeric)');
    expect(sql).toContain('"m"."weight" >= CAST($4 AS numeric)');
    expect(sql).toContain('"m"."weight" < CAST($5 AS numeric)');
    expect(sql).toContain('"m"."weight" IN (CAST($6 AS numeric), CAST($7 AS numeric))');
    // Text, as it was sent: no value became a number on the way.
    expect(parameters.slice(1, 7)).toEqual(['2.50', '2.51', '-1.50', '10.00', '2.50', '9.99']);
    for (const value of ['2.50', '2.51', '-1.50', '10.00', '9.99'])
      expect(sql).not.toContain(value);
  });

  test('a value of a cursor is cast the same way, and the id beside it is not', () => {
    const sort = [{ field: 'weight', direction: 'asc' }];
    const { sql, parameters } = statement('published', { sort }, '9.99');

    expect(sql).toContain(
      '("m"."weight" > CAST($2 AS numeric) OR "m"."weight" IS NULL) or ("m"."weight" = CAST($3 AS numeric) and "m"."id" > $4)',
    );
    expect(parameters.slice(1, 4)).toEqual(['9.99', '9.99', AN_ID]);
    // The order is by the column as it is: its index serves it.
    expect(sql).toContain('order by "m"."weight" asc nulls last, "m"."id" asc nulls last');
  });

  test('a value of another type is bound as it always was: nothing else is cast', () => {
    const { sql } = statement('published', {
      filter: { and: [{ count: { eq: 5 } }, { day: { eq: '2026-12-24' } }] },
    });

    expect(sql).toContain('"m"."count" = $2');
    expect(sql).toContain('"m"."day" = $3');
    expect(sql).not.toContain('CAST($');
  });

  // An amount of money travels as a decimal does (ADR 0168): "price" is
  // bigint with one currency, "fee" bigint with several.
  test('an amount of money is read as text by a cast, beside its currency, and the driver is not asked', () => {
    for (const perspective of ['working', 'published'] as const) {
      const { sql } = statement(perspective, {});
      expect(sql).toContain(
        'CAST("m"."price" AS text) as "price", "m"."price_currency" as "price_currency"',
      );
      expect(sql).toContain(
        'CAST("m"."fee" AS text) as "fee", "m"."fee_currency" as "fee_currency"',
      );
      expect(sql).not.toMatch(/, "m"\."(price|fee)" as /);
    }
  });

  test('an amount of a filter is a parameter of text that the statement casts to the type of its column; a currency is bound', () => {
    const { sql, parameters } = statement('published', {
      filter: {
        and: [
          { price: { amount: { lt: '1000', in: ['5', '7'] } } },
          { fee: { currency: { eq: 'JPY' }, amount: { gte: '-3' } } },
          { fee: { null: true } },
        ],
      },
    });

    expect(sql).toContain(
      '("m"."price" < CAST($2 AS bigint) and "m"."price" IN (CAST($3 AS bigint), CAST($4 AS bigint)))',
    );
    expect(sql).toContain('("m"."fee_currency" = $5 and "m"."fee" >= CAST($6 AS bigint))');
    expect(sql).toContain('"m"."fee" IS NULL');
    // Text, as it was sent: no amount became a number on the way, and none is in the statement.
    expect(parameters.slice(1, 6)).toEqual(['1000', '5', '7', 'JPY', '-3']);
    expect(sql).not.toMatch(/1000|JPY/);
  });

  test('an amount of a cursor is cast the same way, and the order is by the column of the amount', () => {
    const sort = [{ field: 'price', direction: 'asc' }];
    const { sql, parameters } = statement('published', { sort }, '2150');

    expect(sql).toContain(
      '("m"."price" > CAST($2 AS bigint) OR "m"."price" IS NULL) or ("m"."price" = CAST($3 AS bigint) and "m"."id" > $4)',
    );
    expect(parameters.slice(1, 4)).toEqual(['2150', '2150', AN_ID]);
    expect(sql).toContain('order by "m"."price" asc nulls last, "m"."id" asc nulls last');
  });
});

describe('a list in a statement (ADR 0181, 0182)', () => {
  // "labels" and "marks" are lists of options; "channels" is one for each locale.
  function statement(input: Record<string, unknown>, locale: 'hr' | 'en' = 'hr') {
    const checked = checkQuery({
      collection: samples,
      perspective: 'published',
      locale,
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input,
    });
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    return buildSelect(contextOf('published', locale), samples, checked.query).compile();
  }

  test('the column is selected as it is stored: the driver gives the list', () => {
    const { sql } = statement({});
    expect(sql).toContain('"m"."labels" as "labels"');
    expect(sql).toContain('"l"."channels" as "channels"');
  });

  test('"has" and "hasAll" are "@>" and "hasAny" is "&&", each with one parameter that is a list under a cast', () => {
    const { sql, parameters } = statement({
      filter: {
        and: [
          { labels: { has: 'eco' } },
          { labels: { hasAll: ['new', 'sale'] } },
          { labels: { hasAny: ['eco', 'new'] } },
        ],
      },
    });
    expect(sql).toContain(
      '"m"."labels" @> CAST($2 AS text[]) and "m"."labels" @> CAST($3 AS text[]) and "m"."labels" && CAST($4 AS text[])',
    );
    expect(parameters.slice(1, 4)).toEqual([['eco'], ['new', 'sale'], ['eco', 'new']]);
    // Never the form an index of the list cannot answer.
    expect(sql).not.toMatch(/ANY|IN \(/);
    for (const value of ['eco', 'new', 'sale']) expect(sql).not.toContain(value);
  });

  test('a value that is SQL or an array literal is one element of one parameter', () => {
    const { sql, parameters } = statement({
      filter: { marks: { hasAny: ['{curly}', 'one,two', 'say "hi"', 'NULL'] } },
    });
    expect(sql).toContain('"m"."marks" && CAST($2 AS text[])');
    expect(parameters[1]).toEqual(['{curly}', 'one,two', 'say "hi"', 'NULL']);
    expect(sql).not.toMatch(/curly|one,two|say/);
    expect(sql).not.toContain('NULL');
  });

  test('"not" is the NOT of SQL around the operator, and "null" asks whether there is a list', () => {
    const { sql } = statement({
      filter: {
        or: [{ not: { labels: { has: 'eco' } } }, { labels: { null: true } }],
      },
    });
    expect(sql).toContain('(not "m"."labels" @> CAST($2 AS text[]) or "m"."labels" IS NULL)');
  });

  test('a localized list is asked in the row of the locale, and with fallback in the row of the default locale when that one is empty', () => {
    const own = statement({ filter: { channels: { has: 'web' } } }, 'en');
    expect(own.sql).toContain('"l"."channels" @> CAST($2 AS text[])');
    const fallback = statement({ filter: { channels: { has: 'web' } }, fallback: true }, 'en');
    expect(fallback.sql).toContain('COALESCE("l"."channels", "d"."channels") @> CAST(');
    expect(fallback.sql).toContain('COALESCE("l"."channels", "d"."channels") as "channels"');
  });
});
