import fc from 'fast-check';
import { Kysely, PostgresDialect } from 'kysely';
import { describe, expect, test } from 'vitest';

import type { Perspective } from '../../schema/infer-document.ts';
import type { AdminHandle, DeliveryHandle, Tables } from '../database.ts';
import type { PublishedContext, RequestContext, WorkingContext } from '../request-context.ts';
import { checkQuery } from './check-query.ts';
import { buildSelect, escapedForLike } from './read-documents.ts';
import { schemaOf } from './readable-fields.ts';
import { acceptableQuery, content } from './testing/reading-fixtures.ts';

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
} as const;
const working: WorkingContext = {
  ...base,
  perspective: 'working',
  database: unconnected as AdminHandle,
};
const published: PublishedContext = {
  ...base,
  perspective: 'published',
  database: unconnected as DeliveryHandle,
};
const contextOf = (perspective: Perspective): RequestContext =>
  perspective === 'working' ? working : published;

function compiled(perspective: Perspective, input: unknown) {
  const context = contextOf(perspective);
  const checked = checkQuery({
    collection: content,
    perspective,
    locale: context.locale,
    locales: context.locales,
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
    expect(statement.parameters).toEqual(['hr', '%50\\%%', '\\', 'idea', '', 10]);
  });

  test('the working perspective reads the private field and the version, from "content"', () => {
    const statement = compiled('working', {});
    expect(statement.sql).toContain('"m"."internal_note" as "internal_note"');
    expect(statement.sql).toContain('"m"."_version" as "_version"');
    expect(statement.sql).toContain('from "content"."content" as "m"');
    expect(statement.sql).toContain(
      'order by "m"."_created_at" desc nulls last, "m"."id" desc nulls last',
    );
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
      'order by "l"."slug" COLLATE "C" desc nulls last, "m"."status" COLLATE "C" asc nulls last, "m"."published_on" desc nulls last, "m"."id" desc nulls last',
    );
  });

  test('the collation is that of the locale of the request', () => {
    const checked = checkQuery({
      collection: content,
      perspective: 'published',
      locale: 'en',
      locales: ['hr', 'en'],
      input: { sort: [{ field: 'content', direction: 'asc' }] },
    });
    if (!checked.ok) throw new Error('refused');
    const statement = buildSelect({ ...published, locale: 'en' }, content, checked.query).compile();
    expect(statement.sql).toContain('order by "m"."content" COLLATE "en-x-icu" asc');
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

describe('the schema of every table of a statement', () => {
  test.each<Perspective>(['working', 'published'])(
    'a read of %s touches the schema of its perspective and no other, whatever is asked',
    (perspective) => {
      const expected = schemaOf(perspective);
      let withJoin = 0;
      fc.assert(
        fc.property(acceptableQuery(perspective), (input) => {
          const statement = compiled(perspective, input);
          const identifiers = schemables(statement.query);
          const tables = identifiers.filter((identifier) => identifier.schema !== undefined);
          // The two tables of the collection, in the schema of the perspective.
          expect(tables.length).toBeGreaterThan(0);
          for (const table of tables) {
            expect(table.schema).toBe(expected);
            expect(['content', 'content__locales']).toContain(table.name);
          }
          if (tables.length === 2) withJoin += 1;
          // Everything else is read through the two aliases, never through a table by name.
          for (const identifier of identifiers) {
            if (identifier.schema === undefined) expect(['m', 'l']).toContain(identifier.name);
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

describe('the context', () => {
  test('a read of published cannot be given the admin connection, nor a write the delivery one', () => {
    const admin = unconnected as AdminHandle;
    const delivery = unconnected as DeliveryHandle;
    // @ts-expect-error The published perspective is read on the delivery connection.
    const wrong: RequestContext = { ...base, perspective: 'published', database: admin };
    // @ts-expect-error The working state is read and written on the admin connection.
    const alsoWrong: RequestContext = { ...base, perspective: 'working', database: delivery };
    // @ts-expect-error A handle that says nothing about its connection is neither.
    const unmarked: RequestContext = { ...base, perspective: 'published', database: unconnected };
    expect([wrong, alsoWrong, unmarked]).toHaveLength(3);
  });
});
