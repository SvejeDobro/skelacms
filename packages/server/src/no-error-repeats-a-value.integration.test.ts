import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type RunningServer, startTestServer } from './testing/running-server.ts';
import { withoutRequestIds } from './testing/without-request-ids.ts';

// No answer and no line of the log repeats a value a client sent (plan
// repository, ADR 0110, 0124). The reason is the log and whatever stores
// an answer: a password or a token in a variable of the wrong type would
// be written down there. Each case sends a marked value by one of the ways
// a value can be refused, and the mark must be nowhere afterwards. The
// words of an error are not compared: they are those of a library for
// some cases, and this test must hold through its next version.

/** As a string, as a name (an enum in a document cannot have a hyphen) and as a number. */
const TEXT = 'MARK-7f3a';
const NAME = 'MARK_7f3a';
const NUMBER = 73_407_341;
const MARKS = [TEXT, NAME, String(NUMBER)];

let server: RunningServer;

beforeAll(async () => {
  server = await startTestServer('skelatest_novalue');
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

interface Sent {
  readonly name: string;
  readonly path: string;
  readonly init?: RequestInit;
  /** A request that must be refused; one that passes proves nothing. */
  readonly refusedWith: readonly number[];
}

/** The cases whose answer or whose lines of the log hold a mark. */
async function leaksOf(cases: readonly Sent[]): Promise<string[]> {
  const leaks: string[] = [];
  for (const sent of cases) {
    server.out.clear();
    const response = await fetch(`${server.base}${sent.path}`, sent.init);
    const body = await response.text();
    const headers = JSON.stringify([...response.headers.entries()]);
    const log = server.out.text();
    if (!sent.refusedWith.includes(response.status)) {
      leaks.push(`${sent.name}: answered ${String(response.status)}, so nothing was refused`);
    }
    for (const [where, text] of [
      ['answer', body],
      ['headers', headers],
      ['log', log],
    ] as const) {
      // Without the random ids of the requests: one of the marks is digits
      // alone, which an id may hold.
      const said = withoutRequestIds(text);
      if (MARKS.some((mark) => said.includes(mark))) leaks.push(`${sent.name}: in the ${where}`);
    }
  }
  return leaks;
}

const graphql = (name: string, path: string, body: unknown, status = 422): Sent => ({
  name: `${path} ${name}`,
  path,
  init: {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  },
  refusedWith: [status],
});

describe('GraphQL', () => {
  const LIST =
    'query($limit: Int, $filter: SampleFilter, $sort: [SampleSort!]) { samples(limit: $limit, filter: $filter, sort: $sort) { items { name } } }';
  const ONE = 'query($id: ID!) { samplesById(id: $id) { name } }';

  /** Every way graphql-js has to put a value into its words, for a schema that reads. */
  const reading = (path: string): Sent[] => [
    graphql('a variable of another kind', path, { query: LIST, variables: { limit: TEXT } }),
    graphql('a variable that is an object where a number goes', path, {
      query: LIST,
      variables: { limit: { secret: TEXT } },
    }),
    graphql('a literal of another kind', path, {
      query: `{ samples(limit: "${TEXT}") { items { name } } }`,
    }),
    graphql('a number where a text goes, in an input object of a variable', path, {
      query: LIST,
      variables: { filter: { name: { eq: NUMBER } } },
    }),
    graphql('the same, written in the document', path, {
      query: `{ samples(filter: { name: { eq: ${String(NUMBER)} } }) { items { name } } }`,
    }),
    graphql('a value in a list, nested in input objects, in a variable', path, {
      query: LIST,
      variables: { filter: { and: [{ or: [{ rank: { in: [1, TEXT] } }] }] } },
    }),
    graphql('the same, written in the document', path, {
      query: `{ samples(filter: { and: [{ or: [{ rank: { in: [1, "${TEXT}"] } }] }] }) { items { name } } }`,
    }),
    graphql('a text where an input object goes, in a variable', path, {
      query: LIST,
      variables: { filter: TEXT },
    }),
    graphql('the same, written in the document', path, {
      query: `{ samples(filter: "${TEXT}") { items { name } } }`,
    }),
    graphql('a list where one input object goes', path, {
      query: LIST,
      variables: { filter: [TEXT, NUMBER] },
    }),
    graphql('a value of an enum that does not exist, in a variable', path, {
      query: LIST,
      variables: { sort: [{ field: NAME, direction: 'asc' }] },
    }),
    graphql('the same, written in the document', path, {
      query: `{ samples(sort: [{ field: ${NAME}, direction: asc }]) { items { name } } }`,
    }),
    graphql('a text where an enum goes, written in the document', path, {
      query: `{ samples(sort: [{ field: "${TEXT}", direction: asc }]) { items { name } } }`,
    }),
    graphql('a value for a field its input object does not have, in a variable', path, {
      query: LIST,
      variables: { filter: { name: { eq: 'a', startsWith: 'a', secret: TEXT } } },
    }),
    graphql('a required argument given null beside a marked one', path, {
      query: `{ samplesById(id: null) { name } samples(limit: "${TEXT}") { items { name } } }`,
    }),
    graphql('a required variable given null, beside a marked one', path, {
      query:
        'query($id: ID!, $limit: Int) { samplesById(id: $id) { name } samples(limit: $limit) { items { name } } }',
      variables: { id: null, limit: TEXT },
    }),
    graphql('a required variable left out, beside a marked one', path, {
      query:
        'query($id: ID!, $limit: Int) { samplesById(id: $id) { name } samples(limit: $limit) { items { name } } }',
      variables: { limit: TEXT },
    }),
    graphql('a default of a variable of another kind', path, {
      query: `query($limit: Int = "${TEXT}") { samples(limit: $limit) { items { name } } }`,
    }),
    graphql('an argument of a directive of another kind', path, {
      query: `{ samples { items { name @skip(if: "${TEXT}") } } }`,
    }),
    graphql(
      'a document that does not parse after a text',
      path,
      { query: `{ samples(limit: "${TEXT}" { items { name } } }` },
      400,
    ),
    graphql(
      'a document that does not parse at a text',
      path,
      { query: `{ samples "${TEXT}" }` },
      400,
    ),
    graphql(
      'a document that does not parse at a number',
      path,
      { query: `{ samples ${String(NUMBER)} }` },
      400,
    ),
    graphql(
      'a text that does not end',
      path,
      { query: `{ samples(filter: { name: { eq: "${TEXT} } }) { items { name } } }` },
      400,
    ),
    graphql('the name of an operation the document does not have', path, {
      query: ONE,
      variables: { id: 'a' },
      operationName: TEXT,
    }),
    graphql('a value of a key a request does not have', path, { query: ONE, secret: TEXT }),
    graphql('a document that is no string', path, { query: { secret: TEXT } }),
    graphql('variables that are no object', path, { query: ONE, variables: TEXT }),
  ];

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: no refusal of a read repeats a value, in the answer or in the log',
    async (path) => {
      expect(await leaksOf(reading(path))).toEqual([]);
    },
  );

  test('no refusal of a mutation repeats a value, in the answer or in the log', async () => {
    const path = '/admin/api/graphql';
    const CREATE = 'mutation($data: SampleCreateInput!) { createSample(data: $data) { name } }';

    expect(
      await leaksOf([
        graphql('a number where a text goes, in the data of a variable', path, {
          query: CREATE,
          variables: { data: { name: NUMBER } },
        }),
        graphql('a text where a number goes, in the data of a variable', path, {
          query: CREATE,
          variables: { data: { name: 'a', count: TEXT } },
        }),
        graphql('the same, written in the document', path, {
          query: `mutation { createSample(data: { name: "a", count: "${TEXT}" }) { name } }`,
        }),
        graphql('a text where the data go', path, { query: CREATE, variables: { data: TEXT } }),
        graphql('a value for a field the data do not have', path, {
          query: CREATE,
          variables: { data: { name: 'a', secret: TEXT } },
        }),
        graphql('the same, written in the document', path, {
          query: `mutation { createSample(data: { name: "a", secret: "${TEXT}" }) { name } }`,
        }),
        graphql('a version that is a text', path, {
          query: `mutation { updateSample(id: "a", version: "${TEXT}", data: {}) { name } }`,
        }),
        // The scalar JSON, which takes anything of JSON: its refusals are ours (ADR 0176).
        graphql('a variable inside a literal of a JSON', path, {
          query: `mutation($n: Int) { createSample(data: { name: "a", payload: { ${NAME}: $n, text: "${TEXT}" } }) { name } }`,
          variables: { n: NUMBER },
        }),
        graphql('a JSON variable inside a literal of a JSON', path, {
          query: `mutation($x: JSON) { createSample(data: { name: "a", payload: [$x, ${String(NUMBER)}] }) { name } }`,
          variables: { x: { secret: TEXT } },
        }),
        graphql('a word without quotes in a literal of a JSON', path, {
          query: `mutation { createSample(data: { name: "a", payload: { a: ${NAME}, b: "${TEXT}" } }) { name } }`,
        }),
        graphql('a key that is never accepted in a literal of a JSON', path, {
          query: `mutation { createSample(data: { name: "a", payload: { ${NAME}: { prototype: "${TEXT}" } } }) { name } }`,
        }),
        graphql('a literal of a JSON that nests too deep', path, {
          query: `mutation { createSample(data: { name: "a", payload: [[[[[[[[[[["${TEXT}", ${String(NUMBER)}]]]]]]]]]]] }) { name } }`,
        }),
        graphql('a number that would not be read back, in a literal of a JSON', path, {
          query: `mutation { createSample(data: { name: "a", payload: { ${NAME}: ${String(NUMBER)}.00000000000000001, t: "${TEXT}" } }) { name } }`,
        }),
        graphql('a key written twice in a literal of a JSON', path, {
          query: `mutation { createSample(data: { name: "a", payload: { k: "${TEXT}", k: ${String(NUMBER)} } }) { name } }`,
        }),
        graphql('a literal of a JSON in a filter, where none goes', path, {
          query: `{ samples(filter: { payload: { eq: { ${NAME}: "${TEXT}" } } }) { items { name } } }`,
        }),
      ]),
    ).toEqual([]);
  });

  test('a value the data layer refuses is not repeated either', async () => {
    const path = '/admin/api/graphql';
    const CREATE = 'mutation($data: SampleCreateInput!) { createSample(data: $data) { name } }';
    // These run: the answer is 200 with an error of ours.
    expect(
      await leaksOf([
        graphql(
          'a slug that is none',
          path,
          { query: CREATE, variables: { data: { name: 'a', code: `${TEXT} X` } } },
          200,
        ),
        graphql(
          'a date that is none',
          path,
          { query: CREATE, variables: { data: { name: 'a', day: TEXT } } },
          200,
        ),
        graphql(
          'an option that is none',
          path,
          { query: CREATE, variables: { data: { name: 'a', kind: TEXT } } },
          200,
        ),
        graphql(
          'a filter by a date that is none',
          path,
          { query: `{ samples(filter: { day: { eq: "${TEXT}" } }) { items { name } } }` },
          200,
        ),
        graphql(
          'a cursor that is none',
          path,
          { query: `{ samples(after: "${TEXT}") { items { name } } }` },
          200,
        ),
        graphql(
          'an id that is none',
          path,
          { query: `{ samplesById(id: "${TEXT}") { name } }` },
          200,
        ),
        graphql(
          'a JSON that is a text',
          path,
          { query: CREATE, variables: { data: { name: 'a', payload: TEXT } } },
          200,
        ),
        graphql(
          'the same, written in the document',
          path,
          { query: `mutation { createSample(data: { name: "a", payload: "${TEXT}" }) { name } }` },
          200,
        ),
        graphql(
          'a JSON with a key that is never accepted',
          path,
          {
            query: CREATE,
            variables: { data: { name: 'a', payload: { [TEXT]: { constructor: NUMBER } } } },
          },
          200,
        ),
        graphql(
          'a JSON with a text that is none, under a marked key',
          path,
          {
            query: CREATE,
            variables: {
              data: { name: 'a', payload: { [TEXT]: [`${TEXT}${String.fromCharCode(0)}`] } },
            },
          },
          200,
        ),
        graphql(
          'a JSON that nests too deep',
          path,
          {
            query: CREATE,
            variables: { data: { name: 'a', payload: [[[[[[[[[[[TEXT, NUMBER]]]]]]]]]]] } },
          },
          200,
        ),
        graphql(
          'a JSON past the size of its field',
          path,
          { query: CREATE, variables: { data: { name: 'a', internal: [TEXT.repeat(20)] } } },
          200,
        ),
      ]),
    ).toEqual([]);
  });
});

describe('REST', () => {
  const json = (
    name: string,
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Sent => ({
    name: `${method} ${path.split('?')[0] ?? ''} ${name}`,
    path,
    init: {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    },
    refusedWith: [400, 404, 412, 415, 422, 428],
  });
  const get = (name: string, path: string, headers: Record<string, string> = {}): Sent => ({
    name: `GET ${name}`,
    path,
    init: { headers },
    refusedWith: [400, 404, 406],
  });
  const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

  test.each(['/api/samples', '/admin/api/samples'])(
    '%s: no refusal of a read repeats a value of the query, in the answer or in the log',
    async (path) => {
      expect(
        await leaksOf([
          get('a value of a filter of another kind', `${path}?${filter({ count: { eq: TEXT } })}`),
          get('a number where a text goes', `${path}?${filter({ name: { eq: NUMBER } })}`),
          get('a date that is none', `${path}?${filter({ day: { gte: TEXT } })}`),
          get('an option that is none', `${path}?${filter({ kind: { eq: TEXT } })}`),
          get(
            'a value in a list, nested',
            `${path}?${filter({ and: [{ or: [{ rank: { in: [1, TEXT] } }] }] })}`,
          ),
          get(
            'an object where a value goes',
            `${path}?${filter({ name: { eq: { secret: TEXT } } })}`,
          ),
          get(
            'a value of an operator that does not exist',
            `${path}?${filter({ name: { like: TEXT } })}`,
          ),
          get(
            'a value of a field that does not exist',
            `${path}?${filter({ secret: { eq: TEXT } })}`,
          ),
          get(
            'a filter that is no JSON',
            `${path}?filter=${encodeURIComponent(`{"name":"${TEXT}`)}`,
          ),
          get('a filter that is a text', `${path}?filter=${TEXT}`),
          get('a limit that is none', `${path}?limit=${TEXT}`),
          get('a cursor that is none', `${path}?after=${TEXT}`),
          get('a locale that is none', `${path}?locale=${TEXT}`),
          get('a fallback that is none', `${path}?fallback=${TEXT}`),
          get('a value of a parameter that does not exist', `${path}?secret=${TEXT}`),
        ]),
      ).toEqual([]);
    },
  );

  test('no refusal of a write repeats a value of the body or of a header, in the answer or in the log', async () => {
    const path = '/admin/api/samples';
    const created = await server.call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'oznaka' }),
    });
    const { id } = created.body.data as { id: string };

    expect(
      await leaksOf([
        json('a number where a text goes', 'POST', path, { name: NUMBER }),
        json('a text where a number goes', 'POST', path, { name: 'a', count: TEXT }),
        json('an object where a text goes', 'POST', path, { name: { secret: TEXT } }),
        json('a list where a text goes', 'POST', path, { name: [TEXT] }),
        json('a slug that is none', 'POST', path, { name: 'a', code: `${TEXT} X` }),
        json('a date that is none', 'POST', path, { name: 'a', day: TEXT }),
        json('an instant that is none', 'POST', path, { name: 'a', starts: TEXT }),
        json('an option that is none', 'POST', path, { name: 'a', kind: TEXT }),
        json('a text where a boolean goes', 'POST', path, { name: 'a', done: TEXT }),
        json('a value of a field that does not exist', 'POST', path, { name: 'a', secret: TEXT }),
        json('a value of a system field', 'POST', path, { name: 'a', _version: TEXT }),
        json('a body that is a text', 'POST', path, TEXT),
        json('a body that is a list', 'POST', path, [TEXT]),
        {
          name: 'POST a body that is no JSON',
          path,
          init: {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: `{"name":"${TEXT}`,
          },
          refusedWith: [400],
        },
        json(
          'an update with a value of another kind',
          'PATCH',
          `${path}/${id}`,
          { count: TEXT },
          { 'if-match': '"1"' },
        ),
        json(
          'an update with a version that is none',
          'PATCH',
          `${path}/${id}`,
          { name: 'b' },
          { 'if-match': `"${TEXT}"` },
        ),
        json('a publish with a version that is none', 'POST', `${path}/${id}/publish`, undefined, {
          'if-match': TEXT,
        }),
        json(
          'a locale that is none',
          'PATCH',
          `${path}/${id}?locale=${TEXT}`,
          { name: 'b' },
          { 'if-match': '"1"' },
        ),
      ]),
    ).toEqual([]);
  });
});
