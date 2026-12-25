import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';
import { withoutRequestIds } from './testing/without-request-ids.ts';

// A json field over HTTP (plan repository, ADR 0151, 0174 to 0176, 0178),
// on the server as the command starts it: an object or a list through REST
// and through GraphQL, as a variable and written in a document. **The
// three ways hand the data layer the same value or refuse it**, and no
// refusal repeats what was sent (ADR 0167). What the data layer does with
// a json value is held in the core (json.test.ts, json.integration.test.ts),
// and what the scan of a body does in body-scan.integration.test.ts.
//
// Of the samples, "payload" is a json field that is published, and
// "internal" is a private one of at most 64 bytes.

const SAMPLES = '/admin/api/samples';
const GRAPHQL = '/admin/api/graphql';
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

/** A value that must be in no answer and in no line of the log. */
const MARK = 'MARK-9d2c';
const MARK_NAME = 'MARK_9d2c';

let server: RunningServer;
let counter = 0;
/** A name no other sample has: the code of a sample is made from it, and is unique. */
const fresh = (): string => {
  counter += 1;
  return `json ${String(counter)}`;
};

/** A request whose body is this text, byte for byte. */
const post = (path: string, body: string, headers: Record<string, string> = {}): Promise<Answer> =>
  server.call(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
/** A create through REST, with the json value as the text it is sent as. */
const createWith = (field: string, valueText: string): Promise<Answer> =>
  post(SAMPLES, `{"name": ${JSON.stringify(fresh())}, "${field}": ${valueText}}`);
const ask = (path: string, query: string, variables?: unknown): Promise<Answer> =>
  post(path, JSON.stringify(variables === undefined ? { query } : { query, variables }));

const CREATE =
  'mutation($data: SampleCreateInput!) { createSample(data: $data) { id payload internal } }';
/** A create through GraphQL with the value in a variable. */
const createByVariable = (field: string, value: unknown): Promise<Answer> =>
  ask(GRAPHQL, CREATE, { data: { name: fresh(), [field]: value } });
/** A create through GraphQL with the value written in the document. */
const createByLiteral = (
  field: string,
  literal: string,
  variables?: Record<string, unknown>,
  declared = '',
): Promise<Answer> =>
  ask(
    GRAPHQL,
    `mutation${declared} { createSample(data: { name: ${JSON.stringify(fresh())}, ${field}: ${literal} }) { id payload internal } }`,
    variables,
  );

type Problem = NonNullable<NonNullable<Answer['body']['details']>['problems']>[number];
const said = ({ path, fieldPath, rule }: Problem): string =>
  `${path ?? (fieldPath ?? []).join('.')}: ${rule}`;
/** The problems of a REST answer, as "place: rule". */
const problems = (answer: Answer): string[] => (answer.body.details?.problems ?? []).map(said);
/** The problems of a GraphQL answer, the same way. */
const graphqlProblems = (answer: Answer): string[] =>
  (answer.body.errors?.[0]?.extensions.details?.problems ?? []).map(said);
const created = (answer: Answer): { id: string; payload: unknown; internal: unknown } =>
  (answer.body.data as { createSample: { id: string; payload: unknown; internal: unknown } })
    .createSample;
const total = async (): Promise<number> =>
  ((await server.call(`${SAMPLES}?limit=100`)).body.data as unknown[]).length;

/** Lists inside lists, as text. */
const lists = (depth: number, bottom = '1'): string =>
  '['.repeat(depth) + bottom + ']'.repeat(depth);

beforeAll(async () => {
  server = await startTestServer('skelatest_jsonhttp');
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('a value that is taken', () => {
  const VALUE = { title: 'Čaj 😀', tags: ['a', 'b'], more: { on: true, none: null, n: -2.5 } };

  test('REST: an object is answered as an object, in the create and in the read', async () => {
    const answer = await createWith('payload', JSON.stringify(VALUE));
    expect(answer.status).toBe(201);
    const { id, payload } = answer.body.data as { id: string; payload: unknown };
    expect(payload).toEqual(VALUE);
    expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({ payload: VALUE });
  });

  test('a list at the top through each of the three ways: the create, the read, the publish and the read of what is published give the same value', async () => {
    const LIST = [1, 'two', { three: [3, null] }, [], {}, true];
    const literal = '[1, "two", { three: [3, null] }, [], {}, true]';
    const ids: string[] = [];

    const rest = await createWith('payload', JSON.stringify(LIST));
    expect(rest.status).toBe(201);
    expect((rest.body.data as { payload: unknown }).payload).toEqual(LIST);
    ids.push((rest.body.data as { id: string }).id);
    for (const answer of [
      await createByVariable('payload', LIST),
      await createByLiteral('payload', literal),
      await createByLiteral('payload', '$x', { x: LIST }, '($x: JSON)'),
    ]) {
      expect(answer.body.errors).toBeUndefined();
      expect(created(answer).payload).toEqual(LIST);
      ids.push(created(answer).id);
    }

    for (const id of ids) {
      expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({ payload: LIST });
      const published = await server.call(`${SAMPLES}/${id}/publish`, {
        method: 'POST',
        headers: { 'if-match': '"1"' },
      });
      expect(published.status).toBe(200);
      // What is public, through both transports of delivery.
      expect((await server.call(`/api/samples/${id}`)).body.data).toMatchObject({ payload: LIST });
      const asked = await ask(
        '/api/graphql',
        'query($id: ID!) { samplesById(id: $id) { payload } }',
        { id },
      );
      expect(asked.body.data).toEqual({ samplesById: { payload: LIST } });
      // And the working copy after the publish.
      expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({ payload: LIST });
    }
  });

  test('a literal is the JSON it reads as: an object, a list, texts, numbers, true, false and null', async () => {
    const answer = await createByLiteral(
      'payload',
      '{ b: [1, 2.5, -0, 1e2, "t", true, false, null, {}, []], a: { "quoted is no GraphQL": 1 } }'.replace(
        '"quoted is no GraphQL"',
        'plain',
      ),
    );
    expect(answer.body.errors).toBeUndefined();
    expect(created(answer).payload).toEqual({
      b: [1, 2.5, 0, 100, 't', true, false, null, {}, []],
      a: { plain: 1 },
    });
  });

  test.each([
    ['{}', {}],
    ['[]', []],
  ])('%s is a value through each way, and a filter finds it as one', async (text, value) => {
    const rest = await createWith('payload', text);
    const variable = await createByVariable('payload', value);
    const literal = await createByLiteral('payload', text);
    expect((rest.body.data as { payload: unknown }).payload).toEqual(value);
    expect(created(variable).payload).toEqual(value);
    expect(created(literal).payload).toEqual(value);

    const withValue = await server.call(
      `${SAMPLES}?limit=100&${filter({ payload: { null: false } })}`,
    );
    const found = (withValue.body.data as { id: string }[]).map((sample) => sample.id);
    expect(found).toContain(created(variable).id);
    expect(found).toContain(created(literal).id);
  });

  test('null clears, through each way', async () => {
    const start = await createWith('payload', '{"a": 1}');
    const { id } = start.body.data as { id: string };
    const cleared = await server.call(`${SAMPLES}/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': '"1"' },
      body: '{"payload": null}',
    });
    expect(cleared.status).toBe(200);
    expect((cleared.body.data as { payload: unknown }).payload).toBeNull();
    expect(created(await createByVariable('payload', null)).payload).toBeNull();
    expect(created(await createByLiteral('payload', 'null')).payload).toBeNull();
  });

  test('of two equal keys in a body the last is kept, as JSON.parse keeps it', async () => {
    const answer = await createWith('payload', '{"a": 1, "a": 2}');
    expect(answer.status).toBe(201);
    expect((answer.body.data as { payload: unknown }).payload).toEqual({ a: 2 });
  });

  test('the numbers that are read back as written pass: 0.1, 0.10, -0, 1e2 and the last safe whole number', async () => {
    const text = '[0.1, 0.10, -0, 1e2, 9007199254740991, 1.5e-7]';
    const value = [0.1, 0.1, 0, 100, 9007199254740991, 1.5e-7];
    expect((await createWith('payload', text)).body.data).toMatchObject({ payload: value });
    expect(created(await createByLiteral('payload', text)).payload).toEqual(value);
    expect(created(await createByVariable('payload', value)).payload).toEqual(value);
  });

  test('a depth of 10 passes through each way', async () => {
    expect((await createWith('payload', lists(10))).status).toBe(201);
    expect((await createByLiteral('payload', lists(10))).body.errors).toBeUndefined();
    expect(
      (await createByVariable('payload', JSON.parse(lists(10)) as unknown)).body.errors,
    ).toBeUndefined();
  });
});

describe('a key that is never accepted (ADR 0151, 0174, 0176)', () => {
  test.each(['prototype', 'constructor'])(
    '%s, deep in the value: refused by the same rule through REST, a variable and a literal, and nothing is written',
    async (key) => {
      const before = await total();
      const text = `{"${MARK}": [{"${key}": "${MARK}"}]}`;

      const rest = await createWith('payload', text);
      expect(rest.status).toBe(400);
      expect(rest.body.code).toBe('VALIDATION_FAILED');
      expect(problems(rest)).toEqual(['payload: forbiddenKey']);

      const variable = await createByVariable('payload', JSON.parse(text) as unknown);
      expect(variable.status).toBe(200);
      expect(variable.body.data).toBeNull();
      expect(variable.body.errors?.[0]?.extensions.code).toBe('VALIDATION_FAILED');
      expect(graphqlProblems(variable)).toEqual(['payload: forbiddenKey']);

      // Written in the document, the scalar refuses it before anything runs.
      const literal = await createByLiteral('payload', `{ ${MARK_NAME}: [{ ${key}: "${MARK}" }] }`);
      expect(literal.status).toBe(422);
      expect(literal.body.errors?.[0]?.extensions).toMatchObject({
        code: 'VALIDATION_FAILED',
        rule: 'document',
      });
      expect(literal.body.errors?.[0]?.message).toBe(
        'A value written in the document for the argument "data" is not a value of the type "JSON": it holds a key that is never accepted.',
      );

      for (const answer of [rest, variable, literal]) {
        expect(JSON.stringify(answer.body)).not.toContain(MARK);
      }
      expect(await total()).toBe(before);
    },
  );

  test('__proto__: the body that holds it is refused whole, for a key and at no field, in REST and in a variable (ADR 0179); in a literal the scalar refuses it', async () => {
    const before = await total();
    const rest = await createWith('payload', '{"a": {"__proto__": {"admin": true}}}');
    expect(rest.status).toBe(400);
    expect(problems(rest)).toEqual(['body: forbiddenKey']);
    expect(JSON.stringify(rest.body)).toContain('The body holds a key that is never accepted.');

    const variable = await post(
      GRAPHQL,
      `{"query": ${JSON.stringify(CREATE)}, "variables": {"data": {"name": "p", "payload": {"__proto__": {"admin": true}}}}}`,
    );
    expect(variable.status).toBe(400);
    expect(problems(variable)).toEqual(['body: forbiddenKey']);
    // The same for the filter of a URL, at its own place.
    const inUrl = await server.call(
      `${SAMPLES}?filter=${encodeURIComponent('{"payload":{"__proto__":{"null":true}}}')}`,
    );
    expect(inUrl.status).toBe(400);
    expect(problems(inUrl)).toEqual(['query.filter: forbiddenKey']);
    for (const answer of [rest, variable, inUrl]) {
      expect(JSON.stringify(answer.body)).not.toMatch(/__proto__|admin/);
    }

    const literal = await createByLiteral('payload', '{ a: { __proto__: { admin: true } } }');
    expect(literal.status).toBe(422);
    expect(literal.body.errors?.[0]?.message).toContain('a key that is never accepted');
    expect(await total()).toBe(before);
    expect(({} as Record<string, unknown>)['admin']).toBeUndefined();
  });

  test('under a list at the top too: the check goes by the kind of the field, not by the value being an object', async () => {
    const before = await total();
    for (const key of ['prototype', 'constructor']) {
      const text = `[1, [{"${key}": "${MARK}"}]]`;
      const rest = await createWith('payload', text);
      expect(rest.status).toBe(400);
      expect(problems(rest)).toEqual(['payload: forbiddenKey']);
      const variable = await createByVariable('payload', JSON.parse(text) as unknown);
      expect(graphqlProblems(variable)).toEqual(['payload: forbiddenKey']);
      const literal = await createByLiteral('payload', `[1, [{ ${key}: "${MARK}" }]]`);
      expect(literal.status).toBe(422);
      for (const answer of [rest, variable, literal]) {
        expect(JSON.stringify(answer.body)).not.toContain(MARK);
      }
    }
    expect(await total()).toBe(before);
  });

  test('in the private field too', async () => {
    expect(problems(await createWith('internal', '{"prototype": 1}'))).toEqual([
      'internal: forbiddenKey',
    ]);
  });
});

describe('a literal of the scalar JSON (ADR 0176)', () => {
  const refusedAs = async (
    literal: string,
    variables?: Record<string, unknown>,
    declared = '',
  ): Promise<string> => {
    const before = await total();
    const answer = await createByLiteral('payload', literal, variables, declared);
    expect(answer.status).toBe(422);
    expect(answer.body.data).toBeUndefined();
    // Every error of the answer is one about the document. Beside ours, GraphQL
    // may say that a variable of another type stands where a JSON goes.
    const errors = answer.body.errors ?? [];
    for (const error of errors) {
      expect(error.extensions).toMatchObject({ code: 'VALIDATION_FAILED', rule: 'document' });
    }
    // No refusal repeats a value: not the text, not the name, not the number (ADR 0167).
    // Without the random id of the request, which may hold the digits.
    const whole = withoutRequestIds(JSON.stringify(answer.body));
    for (const mark of [MARK, MARK_NAME, '73407341']) expect(whole).not.toContain(mark);
    expect(await total()).toBe(before);
    const start =
      'A value written in the document for the argument "data" is not a value of the type "JSON": ';
    const ours = errors.filter((error) => error.message.startsWith(start));
    expect(ours).toHaveLength(1);
    const message = ours[0]?.message ?? '';
    return message.slice(start.length);
  };

  test.each([
    ['in an object', `{ a: $n, b: "${MARK}" }`, '($n: Int)'],
    ['in a list', `[1, $n, "${MARK}"]`, '($n: Int)'],
    ['deep inside', `{ a: [{ b: { c: $n } }], d: "${MARK}" }`, '($n: Int)'],
    ['a whole value inside another', `{ a: $x, ${MARK_NAME}: 1 }`, '($x: JSON)'],
  ])(
    'a variable %s is refused: a variable is the whole value',
    async (_where, literal, declared) => {
      const variables = declared === '($n: Int)' ? { n: 73407341 } : { x: { secret: MARK } };
      expect(await refusedAs(literal, variables, declared)).toBe(
        'a variable is the whole value or no part of it.',
      );
    },
  );

  test('a variable that is the whole value is taken, and judged as a variable is', async () => {
    const taken = await createByLiteral('payload', '$x', { x: { a: [1] } }, '($x: JSON)');
    expect(created(taken).payload).toEqual({ a: [1] });
    const refused = await createByLiteral(
      'payload',
      '$x',
      { x: { prototype: MARK } },
      '($x: JSON)',
    );
    expect(refused.status).toBe(200);
    expect(graphqlProblems(refused)).toEqual(['payload: forbiddenKey']);
    expect(JSON.stringify(refused.body)).not.toContain(MARK);
  });

  test.each([`{ a: ${MARK_NAME} }`, `[${MARK_NAME}]`, '{ a: [yes] }'])(
    'a word without quotes (%s) is no JSON: an enum of GraphQL is not a text',
    async (literal) => {
      expect(await refusedAs(literal)).toBe('a word without quotes is no JSON.');
    },
  );

  test('a depth of 11 is refused in the document', async () => {
    expect(await refusedAs(lists(11, `"${MARK}"`))).toBe('it nests deeper than 10 levels.');
    expect(
      await refusedAs(
        `{ a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: 1 } } } } } } } } } } }`,
      ),
    ).toBe('it nests deeper than 10 levels.');
  });

  test.each(['0.30000000000000001', '1.0000000000000001', '9007199254740993', '1e400', '-1e400'])(
    'the number %s would not be read back as it was written, and is refused',
    async (number) => {
      expect(await refusedAs(`{ n: ${number}, s: "${MARK}" }`)).toBe(
        'it holds a number that would not be read back as it was written.',
      );
      expect(await refusedAs(`[[${number}]]`)).toBe(
        'it holds a number that would not be read back as it was written.',
      );
    },
  );

  test('two equal keys in a literal are refused by the rules of GraphQL, and the words name the key and no value', async () => {
    const before = await total();
    const answer = await createByLiteral('payload', `{ k: "${MARK}", k: 73407341 }`);
    expect(answer.status).toBe(422);
    expect(answer.body.errors?.[0]?.extensions).toMatchObject({
      code: 'VALIDATION_FAILED',
      rule: 'document',
    });
    // The key is a name the client wrote in the document, which stays (ADR 0167).
    expect(answer.body.errors?.[0]?.message).toBe('There can be only one input field named "k".');
    expect(JSON.stringify(answer.body)).not.toContain(MARK);
    expect(withoutRequestIds(JSON.stringify(answer.body))).not.toContain('73407341');
    expect(await total()).toBe(before);
  });

  test.each([`"${MARK}"`, '5', 'true', '2.5'])(
    'a top that is no object and no list (%s) is left to the data layer, which answers as for a variable',
    async (literal) => {
      const answer = await createByLiteral('payload', literal);
      expect(answer.status).toBe(200);
      expect(graphqlProblems(answer)).toEqual(['payload: type']);
      expect(JSON.stringify(answer.body)).not.toContain(MARK);
    },
  );

  test('the default of a variable is a literal too: GraphQL has no variable there, and the scalar judges the rest', async () => {
    const before = await total();
    const answer = await ask(
      GRAPHQL,
      `mutation($n: Int, $x: JSON = { a: $n, b: "${MARK}" }) { createSample(data: { name: "default", payload: $x }) { id } }`,
    );
    // The grammar of GraphQL refuses a variable in a default: the document does not parse.
    expect(answer.status).toBe(400);
    expect(JSON.stringify(answer.body)).not.toContain(MARK);
    const taken = await ask(
      GRAPHQL,
      `mutation($x: JSON = { prototype: "${MARK}" }) { createSample(data: { name: "default", payload: $x }) { id } }`,
    );
    expect(taken.status).toBe(422);
    expect(JSON.stringify(taken.body)).not.toContain(MARK);
    expect(await total()).toBe(before);
  });
});

describe('what the data layer refuses is VALIDATION_FAILED, never an error of the database (ADR 0174)', () => {
  // Written with their escapes: the body is valid JSON, and the value it parses to is no text.
  const NUL = '\\u0000';
  const LONE = '\\ud800';
  const cases: [string, string, string][] = [
    [
      'a NUL in a value at the depth 5',
      `{"a": {"b": {"c": {"d": {"${MARK}": "x${NUL}"}}}}}`,
      'invalidText',
    ],
    [
      'a NUL in a key at the depth 5',
      `{"a": {"b": {"c": {"d": {"k${NUL}": "${MARK}"}}}}}`,
      'invalidText',
    ],
    ['a lone surrogate in a value at the depth 5', `[[[[["${LONE}", "${MARK}"]]]]]`, 'invalidText'],
    ['a lone surrogate in a key at the depth 5', `[[[[{"${LONE}": "${MARK}"}]]]]`, 'invalidText'],
    ['a depth of 11', lists(11, `"${MARK}"`), 'depth'],
    ['a whole number past the safe range', `{"${MARK}": 9007199254740992}`, 'number'],
    ['a text', `"${MARK}"`, 'type'],
    ['a text that holds JSON', '"{}"', 'type'],
    ['a number', '5', 'type'],
    ['true', 'true', 'type'],
  ];

  test.each(cases)('%s: through REST and through a variable', async (_what, text, rule) => {
    const before = await total();
    const rest = await createWith('payload', text);
    expect(rest.status).toBe(400);
    expect(rest.body.code).toBe('VALIDATION_FAILED');
    expect(problems(rest)).toEqual([`payload: ${rule}`]);

    const variable = await createByVariable('payload', JSON.parse(text) as unknown);
    expect(variable.status).toBe(200);
    expect(variable.body.errors?.[0]?.extensions.code).toBe('VALIDATION_FAILED');
    expect(graphqlProblems(variable)).toEqual([`payload: ${rule}`]);

    for (const answer of [rest, variable]) {
      expect(JSON.stringify(answer.body)).not.toContain(MARK);
    }
    expect(await total()).toBe(before);
  });

  test('a text that is none in a literal is refused the same way: the escape is read by GraphQL, and the data layer judges the value', async () => {
    const answer = await createByLiteral('payload', `{ a: { b: { c: { d: ["x${NUL}"] } } } }`);
    expect(answer.status).toBe(200);
    expect(graphqlProblems(answer)).toEqual(['payload: invalidText']);
  });

  test('the log holds none of it', () => {
    expect(server.out.text()).not.toContain(MARK);
    expect(server.out.text()).not.toContain(MARK_NAME);
  });
});

describe('the size (ADR 0174)', () => {
  test('of the field with maxBytes 64, with letters of two bytes: 64 bytes pass and 65 do not, through each way', async () => {
    // {"a":"…"} is 8 bytes around the text.
    const at = { a: 'č'.repeat(28) };
    const over = { a: `${'č'.repeat(28)}x` };
    expect(Buffer.byteLength(JSON.stringify(at), 'utf8')).toBe(64);
    expect(Buffer.byteLength(JSON.stringify(over), 'utf8')).toBe(65);

    // Spaces in the body are not the value: its size is that of the text without them.
    const spaced = await createWith('internal', `{   "a"  :  "${at.a}"   }`);
    expect(spaced.status).toBe(201);
    expect((spaced.body.data as { internal: unknown }).internal).toEqual(at);
    expect(created(await createByVariable('internal', at)).internal).toEqual(at);
    expect(created(await createByLiteral('internal', `{ a: "${at.a}" }`)).internal).toEqual(at);

    expect(problems(await createWith('internal', JSON.stringify(over)))).toEqual([
      'internal: tooLarge',
    ]);
    expect(graphqlProblems(await createByVariable('internal', over))).toEqual([
      'internal: tooLarge',
    ]);
    expect(graphqlProblems(await createByLiteral('internal', `{ a: "${over.a}" }`))).toEqual([
      'internal: tooLarge',
    ]);
  });

  test('of every field, 65 536 bytes: exactly the limit passes and one byte over does not', async () => {
    const at = { a: '€'.repeat(21_842) + 'xx' };
    expect(Buffer.byteLength(JSON.stringify(at), 'utf8')).toBe(65_536);
    const taken = await createWith('payload', JSON.stringify(at));
    expect(taken.status).toBe(201);
    expect((taken.body.data as { payload: unknown }).payload).toEqual(at);
    expect(problems(await createWith('payload', JSON.stringify({ a: `${at.a}x` })))).toEqual([
      'payload: tooLarge',
    ]);
  });
});

describe('the private field (ADR 0151)', () => {
  test('is written and read in the admin, and is no part of what is public: no field, no filter, no value', async () => {
    const secret = { token: 'SECRET-51c8e0' };
    const made = await createByVariable('internal', secret);
    const { id } = created(made);
    expect(created(made).internal).toEqual(secret);
    const published = await server.call(`${SAMPLES}/${id}/publish`, {
      method: 'POST',
      headers: { 'if-match': '"1"' },
    });
    expect(published.status).toBe(200);

    const read = await server.call(`/api/samples/${id}`);
    expect(read.status).toBe(200);
    expect(Object.keys(read.body.data as object)).not.toContain('internal');
    const list = await server.call('/api/samples?limit=100');
    expect(JSON.stringify(list.body)).not.toContain('SECRET-51c8e0');

    const byFilter = await server.call(`/api/samples?${filter({ internal: { null: false } })}`);
    expect(byFilter.status).toBe(400);
    expect(problems(byFilter)).toEqual(['filter.internal: unknownField']);

    const asked = await ask('/api/graphql', '{ samples { items { internal } } }');
    expect(asked.status).toBe(422);
    const filtered = await ask(
      '/api/graphql',
      '{ samples(filter: { internal: { null: false } }) { items { name } } }',
    );
    expect(filtered.status).toBe(422);
    const all = await ask('/api/graphql', '{ samples(limit: 100) { items { id name payload } } }');
    expect(all.status).toBe(200);
    expect(JSON.stringify(all.body)).not.toContain('SECRET-51c8e0');
  });
});

describe('a filter and a sort (ADR 0151, 0176)', () => {
  test('a list is filtered by whether the field has a value, in REST and in GraphQL, with the same result', async () => {
    const rest = await server.call(`${SAMPLES}?limit=100&${filter({ payload: { null: true } })}`);
    expect(rest.status).toBe(200);
    const asked = await ask(
      GRAPHQL,
      '{ samples(filter: { payload: { null: true } }, limit: 100) { items { id payload } } }',
    );
    const items = (asked.body.data as { samples: { items: { id: string; payload: unknown }[] } })
      .samples.items;
    expect(items.map((item) => item.id)).toEqual(
      (rest.body.data as { id: string }[]).map((sample) => sample.id),
    );
    expect(items.every((item) => item.payload === null)).toBe(true);
  });

  test('nothing is compared with the value and nothing looks into it', async () => {
    for (const asked of [{ payload: { eq: { a: 1 } } }, { payload: { a: { eq: 1 } } }]) {
      const rest = await server.call(`${SAMPLES}?${filter(asked)}`);
      expect(rest.status).toBe(400);
      expect(rest.body.code).toBe('VALIDATION_FAILED');
    }
    const inGraphql = await ask(
      GRAPHQL,
      `{ samples(filter: { payload: { eq: { a: "${MARK}" } } }) { items { id } } }`,
    );
    expect(inGraphql.status).toBe(422);
    expect(JSON.stringify(inGraphql.body)).not.toContain(MARK);
  });

  test('no list is sorted by it', async () => {
    const rest = await server.call(`${SAMPLES}?sort=payload`);
    expect(problems(rest)).toEqual(['sort[0].field: notSortable']);
    const inGraphql = await ask(
      GRAPHQL,
      '{ samples(sort: [{ field: payload, direction: asc }]) { items { id } } }',
    );
    expect(inGraphql.status).toBe(422);
  });

  test('the schema says so: the scalar, a filter of one member, and no key of a sort', async () => {
    const answer = await ask(
      GRAPHQL,
      '{ scalar: __type(name: "JSON") { kind } filter: __type(name: "JsonFilter") { inputFields { name type { name } } } sort: __type(name: "SampleSortField") { enumValues { name } } }',
    );
    const data = answer.body.data as {
      scalar: unknown;
      filter: unknown;
      sort: { enumValues: { name: string }[] };
    };
    expect(data.scalar).toEqual({ kind: 'SCALAR' });
    expect(data.filter).toEqual({ inputFields: [{ name: 'null', type: { name: 'Boolean' } }] });
    const keys = data.sort.enumValues.map((one) => one.name);
    expect(keys).toContain('name');
    expect(keys).not.toContain('payload');
    expect(keys).not.toContain('internal');
  });
});
