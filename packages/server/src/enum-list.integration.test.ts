import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// A list of options over HTTP (plan repository, ADR 0180 to 0182), on the
// server as the command starts it: written and read through REST and
// through GraphQL, as a variable and written in a document, and asked
// about with the three operators of a filter. **The ways hand the data
// layer the same list or refuse it**, and no refusal repeats what was sent
// (ADR 0167). What the data layer does with a list is held in the core
// (enum-list.integration.test.ts, every-field-type.integration.test.ts).
//
// Of the samples, "labels" is a list of three options with an index,
// "marks" one whose options hold every character that means something in
// the text of an array of PostgreSQL, "channels" a localized one, and
// "flags" a private one with a default.

const SAMPLES = '/admin/api/samples';
const PUBLIC = '/api/samples';
const ADMIN_GRAPHQL = '/admin/api/graphql';
const PUBLIC_GRAPHQL = '/api/graphql';
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

/** The options of "marks", as the definition has them. */
const HOSTILE = ['say "hi"', 'one,two', '{curly}', 'back\\slash', 'NULL'];
/** A value that must be in no answer. */
const MARK = 'MARK-7e1f';

let server: RunningServer;
let counter = 0;
/** A name no other sample has: the code of a sample is made from it, and is unique. */
const fresh = (): string => {
  counter += 1;
  return `lista ${String(counter)}`;
};

const send = (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> =>
  server.call(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ask = (path: string, query: string, variables?: unknown): Promise<Answer> =>
  send('POST', path, variables === undefined ? { query } : { query, variables });

type Problem = NonNullable<NonNullable<Answer['body']['details']>['problems']>[number];
const said = ({ path, fieldPath, rule }: Problem): string =>
  `${path ?? (fieldPath ?? []).join('.')}: ${rule}`;
/** The problems of a REST answer, as "place: rule". */
const problems = (answer: Answer): string[] => (answer.body.details?.problems ?? []).map(said);
/** The problems of a GraphQL answer, the same way. */
const graphqlProblems = (answer: Answer): string[] =>
  (answer.body.errors?.[0]?.extensions.details?.problems ?? []).map(said);

interface Sample {
  readonly id: string;
  readonly name: string;
  readonly labels?: unknown;
  readonly marks?: unknown;
  readonly channels?: unknown;
  readonly flags?: unknown;
}
const document = (answer: Answer): Sample => answer.body.data as Sample;
const FIELDS = 'id name labels marks channels';
const CREATE = `mutation($data: SampleCreateInput!, $locale: String) { createSample(data: $data, locale: $locale) { ${FIELDS} flags _version } }`;
const UPDATE = `mutation($id: ID!, $version: Int!, $data: SampleUpdateInput!, $locale: String) { updateSample(id: $id, version: $version, data: $data, locale: $locale) { ${FIELDS} flags _version } }`;
const BY_ID = `query($id: ID!, $locale: String, $fallback: Boolean) { samplesById(id: $id, locale: $locale, fallback: $fallback) { ${FIELDS} } }`;
const LIST = `query($filter: SampleFilter, $locale: String, $fallback: Boolean) { samples(filter: $filter, locale: $locale, fallback: $fallback, limit: 100) { items { ${FIELDS} } } }`;
const made = (answer: Answer, by: 'createSample' | 'updateSample' = 'createSample'): Sample => {
  expect(answer.body.errors).toBeUndefined();
  const value = (answer.body.data as Record<string, Sample | undefined>)[by];
  if (value === undefined) throw new Error('The answer holds no document.');
  return value;
};
const createByVariable = (data: Record<string, unknown>): Promise<Answer> =>
  ask(ADMIN_GRAPHQL, CREATE, { data: { name: fresh(), ...data } });
/** A create through GraphQL with the fields written in the document. */
const createByLiteral = (fields: string): Promise<Answer> =>
  ask(
    ADMIN_GRAPHQL,
    `mutation { createSample(data: { name: ${JSON.stringify(fresh())}, ${fields} }) { ${FIELDS} flags _version } }`,
  );
const publish = async (id: string, version = 1): Promise<void> => {
  const answer = await send('POST', `${SAMPLES}/${id}/publish`, undefined, {
    'if-match': `"${String(version)}"`,
  });
  expect(answer.status).toBe(200);
};
const total = async (): Promise<number> =>
  ((await server.call(`${SAMPLES}?limit=100`)).body.data as unknown[]).length;

beforeAll(async () => {
  server = await startTestServer('skelatest_enumlisthttp');
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('a list that is taken', () => {
  test('through REST, a variable and a literal: the create, the read, the publish and what is public give the list in the order it was written', async () => {
    // Neither the order of the definition (new, sale, eco) nor of the alphabet.
    const LABELS = ['sale', 'eco', 'new'];
    const ids: string[] = [];

    const rest = await send('POST', SAMPLES, { name: fresh(), labels: LABELS });
    expect(rest.status).toBe(201);
    expect(document(rest).labels).toEqual(LABELS);
    ids.push(document(rest).id);
    for (const answer of [
      await createByVariable({ labels: LABELS }),
      await createByLiteral('labels: ["sale", "eco", "new"]'),
    ]) {
      expect(made(answer).labels).toEqual(LABELS);
      ids.push(made(answer).id);
    }

    for (const id of ids) {
      expect(document(await server.call(`${SAMPLES}/${id}`)).labels).toEqual(LABELS);
      await publish(id);
      expect(document(await server.call(`${PUBLIC}/${id}`)).labels).toEqual(LABELS);
      const asked = await ask(
        PUBLIC_GRAPHQL,
        'query($id: ID!) { samplesById(id: $id) { labels } }',
        {
          id,
        },
      );
      expect(asked.body.data).toEqual({ samplesById: { labels: LABELS } });
      const working = await ask(ADMIN_GRAPHQL, BY_ID, { id });
      expect((working.body.data as { samplesById: Sample }).samplesById.labels).toEqual(LABELS);
    }
  });

  test('an update replaces the whole list and null clears it, through REST and through GraphQL', async () => {
    const start = document(await send('POST', SAMPLES, { name: fresh(), labels: ['new'] }));
    const replaced = await send(
      'PATCH',
      `${SAMPLES}/${start.id}`,
      { labels: ['eco', 'sale'] },
      { 'if-match': '"1"' },
    );
    expect(document(replaced).labels).toEqual(['eco', 'sale']);
    const again = await ask(ADMIN_GRAPHQL, UPDATE, {
      id: start.id,
      version: 2,
      data: { labels: ['new', 'eco'] },
    });
    expect(made(again, 'updateSample').labels).toEqual(['new', 'eco']);
    const cleared = await ask(ADMIN_GRAPHQL, UPDATE, {
      id: start.id,
      version: 3,
      data: { labels: null },
    });
    expect(made(cleared, 'updateSample').labels).toBeNull();
    expect(document(await server.call(`${SAMPLES}/${start.id}`)).labels).toBeNull();
  });

  test('a field that is not sent gets its default, which is a list, and a field without one gets null', async () => {
    const created = document(await send('POST', SAMPLES, { name: fresh() }));
    expect(created).toMatchObject({ labels: null, marks: null, channels: null, flags: ['review'] });
  });
});

describe('the empty list is no value (ADR 0180)', () => {
  test.each([
    ['REST', (): Promise<Answer> => send('POST', SAMPLES, { name: fresh(), labels: [] })],
    ['a variable', (): Promise<Answer> => createByVariable({ labels: [] })],
    ['a literal', (): Promise<Answer> => createByLiteral('labels: []')],
  ])('%s: a create with [] answers null, and so does every read after it', async (way, create) => {
    const answer = await create();
    const created = way === 'REST' ? document(answer) : made(answer);
    expect(created.labels).toBeNull();
    const { id } = created;

    expect(document(await server.call(`${SAMPLES}/${id}`)).labels).toBeNull();
    await publish(id);
    expect(document(await server.call(`${PUBLIC}/${id}`)).labels).toBeNull();
    const asked = await ask(PUBLIC_GRAPHQL, 'query($id: ID!) { samplesById(id: $id) { labels } }', {
      id,
    });
    expect(asked.body.data).toEqual({ samplesById: { labels: null } });

    // "null: true" finds it, in the working state and in what is public, through both transports.
    const idsOf = (found: Answer): string[] =>
      (found.body.data as { id: string }[]).map((sample) => sample.id);
    for (const path of [SAMPLES, PUBLIC]) {
      const without = await server.call(`${path}?limit=100&${filter({ labels: { null: true } })}`);
      expect(idsOf(without)).toContain(id);
      const withOne = await server.call(`${path}?limit=100&${filter({ labels: { null: false } })}`);
      expect(idsOf(withOne)).not.toContain(id);
    }
    for (const path of [ADMIN_GRAPHQL, PUBLIC_GRAPHQL]) {
      const without = await ask(
        path,
        '{ samples(filter: { labels: { null: true } }, limit: 100) { items { id } } }',
      );
      expect(
        (without.body.data as { samples: { items: { id: string }[] } }).samples.items.map(
          (sample) => sample.id,
        ),
      ).toContain(id);
    }
  });

  test('an update with [] takes the list away, through REST and through GraphQL, and what is public keeps it until the next publish', async () => {
    const start = document(await send('POST', SAMPLES, { name: fresh(), labels: ['new', 'eco'] }));
    await publish(start.id);

    const emptied = await send(
      'PATCH',
      `${SAMPLES}/${start.id}`,
      { labels: [] },
      { 'if-match': '"1"' },
    );
    expect(emptied.status).toBe(200);
    expect(document(emptied).labels).toBeNull();
    expect(document(await server.call(`${SAMPLES}/${start.id}`)).labels).toBeNull();
    expect(document(await server.call(`${PUBLIC}/${start.id}`)).labels).toEqual(['new', 'eco']);
    await publish(start.id, 2);
    expect(document(await server.call(`${PUBLIC}/${start.id}`)).labels).toBeNull();

    const filled = await ask(ADMIN_GRAPHQL, UPDATE, {
      id: start.id,
      version: 2,
      data: { labels: ['sale'] },
    });
    expect(made(filled, 'updateSample').labels).toEqual(['sale']);
    const again = await ask(ADMIN_GRAPHQL, UPDATE, {
      id: start.id,
      version: 3,
      data: { labels: [] },
    });
    expect(made(again, 'updateSample').labels).toBeNull();
  });
});

describe('what is refused is said at its place (ADR 0180, 0181)', () => {
  /** What is no list of labels, and where the data layer says so. */
  const AT_A_PLACE: readonly (readonly [string, unknown, string])[] = [
    ['an element that is no option', ['new', 'sale', MARK], 'labels.2: option'],
    ['an option twice', ['new', 'sale', 'new'], 'labels.2: duplicate'],
    // More elements than there are options: of the field, and no element is looked at.
    ['more elements than options', [MARK, MARK, MARK, MARK], 'labels: maxItems'],
  ];

  test.each(AT_A_PLACE)(
    '%s: the same problem at the same place through REST and through a variable, and nothing is written',
    async (_what, labels, problem) => {
      const before = await total();
      const [name, position] = problem.split(':')[0]?.split('.') ?? [];
      const fieldPath = position === undefined ? [name] : [name, Number(position)];

      const rest = await send('POST', SAMPLES, { name: fresh(), labels });
      expect(rest.status).toBe(400);
      expect(rest.body.code).toBe('VALIDATION_FAILED');
      expect(problems(rest)).toEqual([problem]);
      // A position is a number in the path, not a text (ADR 0170).
      expect(rest.body.details?.problems?.[0]).toMatchObject({ field: 'labels', fieldPath });

      const variable = await createByVariable({ labels });
      expect(variable.status).toBe(200);
      expect(variable.body.data).toBeNull();
      expect(variable.body.errors?.[0]?.extensions.code).toBe('VALIDATION_FAILED');
      expect(graphqlProblems(variable)).toEqual([problem]);
      expect(variable.body.errors?.[0]?.extensions.details).toEqual(rest.body.details);

      for (const answer of [rest, variable])
        expect(JSON.stringify(answer.body)).not.toContain(MARK);
      expect(await total()).toBe(before);
    },
  );

  test('an update that is refused leaves the list and the version', async () => {
    const start = document(await send('POST', SAMPLES, { name: fresh(), labels: ['eco'] }));
    const answer = await send(
      'PATCH',
      `${SAMPLES}/${start.id}`,
      { labels: ['eco', 'new', 'eco'] },
      { 'if-match': '"1"' },
    );
    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['labels.2: duplicate']);
    expect(document(await server.call(`${SAMPLES}/${start.id}`))).toMatchObject({
      labels: ['eco'],
      _version: 1,
    });
  });

  test.each([
    ['a number', ['new', 'sale', 5]],
    ['null', ['new', 'sale', null]],
    ['a list in the list', ['new', 'sale', ['eco']]],
    ['an object', ['new', 'sale', { value: 'eco' }]],
  ])(
    'an element that is %s: REST says "type" at its position, and GraphQL refuses the variable before anything runs',
    async (_what, labels) => {
      const before = await total();
      const rest = await send('POST', SAMPLES, { name: fresh(), labels });
      expect(rest.status).toBe(400);
      expect(rest.body.code).toBe('VALIDATION_FAILED');
      expect(problems(rest)).toEqual(['labels.2: type']);
      expect(rest.body.details?.problems?.[0]?.fieldPath).toEqual(['labels', 2]);

      const variable = await createByVariable({ labels });
      expect(variable.status).toBe(422);
      expect(variable.body.errors?.[0]?.extensions).toMatchObject({
        code: 'VALIDATION_FAILED',
        rule: 'operation',
      });
      // It says where, by the names of the schema and a position, and not what.
      expect(variable.body.errors?.[0]?.message).toBe(
        'The variable "$data" is not a value of the type "SampleCreateInput!": see "data.labels.2", of the type "String!".',
      );
      expect(await total()).toBe(before);
    },
  );

  test('written in the document, an element of another kind and a list in the list are refused before anything runs', async () => {
    const before = await total();
    for (const literal of ['["sale", 5]', '["sale", ["eco"]]', '["sale", null]', '{ a: "sale" }']) {
      const answer = await createByLiteral(`labels: ${literal}`);
      expect(answer.status, literal).toBe(422);
      expect(answer.body.errors?.[0]?.extensions, literal).toMatchObject({
        code: 'VALIDATION_FAILED',
        rule: 'document',
      });
    }
    expect(await total()).toBe(before);
  });

  test('a text where a list belongs, also one written as an array of PostgreSQL: REST says "type" of the field, and in GraphQL it is one element, which is no option', async () => {
    const before = await total();
    for (const text of ['{new,sale}', '{}', 'new,sale', '["new"]']) {
      const rest = await send('POST', SAMPLES, { name: fresh(), labels: text });
      expect(rest.status, text).toBe(400);
      expect(rest.body.code, text).toBe('VALIDATION_FAILED');
      expect(problems(rest), text).toEqual(['labels: type']);

      // GraphQL reads one value where a list is asked as a list of that
      // value (its specification, and ADR 0182). The data layer gets
      // ["{new,sale}"], and refuses it by its own rule: it is never text
      // that the database would read as an array.
      for (const answer of [
        await createByVariable({ labels: text }),
        await createByLiteral(`labels: ${JSON.stringify(text)}`),
      ]) {
        expect(answer.status, text).toBe(200);
        expect(answer.body.data, text).toBeNull();
        expect(answer.body.errors?.[0]?.extensions.code, text).toBe('VALIDATION_FAILED');
        expect(graphqlProblems(answer), text).toEqual(['labels.0: option']);
      }
    }
    expect(await total()).toBe(before);
  });

  test('one option where a list belongs: REST refuses it, and GraphQL reads it as a list of one (a known difference, ADR 0182)', async () => {
    const rest = await send('POST', SAMPLES, { name: fresh(), labels: 'new' });
    expect(problems(rest)).toEqual(['labels: type']);
    expect(made(await createByVariable({ labels: 'new' })).labels).toEqual(['new']);
    expect(made(await createByLiteral('labels: "new"')).labels).toEqual(['new']);
  });

  test('no refusal repeats what was sent', async () => {
    const answers = [
      await send('POST', SAMPLES, { name: fresh(), labels: [MARK] }),
      await send('POST', SAMPLES, { name: fresh(), labels: MARK }),
      await send('POST', SAMPLES, { name: fresh(), labels: ['new', [MARK]] }),
      await send('POST', SAMPLES, { name: fresh(), labels: ['new', { [MARK]: MARK }] }),
      await createByVariable({ labels: [MARK] }),
      await createByVariable({ labels: ['new', [MARK]] }),
      await createByVariable({ labels: ['new', { [MARK]: MARK }] }),
      await createByLiteral(`labels: ["new", ["${MARK}"]]`),
      await createByLiteral(`labels: ["${MARK}"]`),
      await server.call(`${SAMPLES}?${filter({ labels: { has: MARK } })}`),
      await server.call(`${SAMPLES}?${filter({ labels: { hasAny: ['new', MARK] } })}`),
      await server.call(`${SAMPLES}?${filter({ labels: { hasAll: MARK } })}`),
      await ask(ADMIN_GRAPHQL, LIST, { filter: { labels: { has: MARK } } }),
      await ask(ADMIN_GRAPHQL, LIST, { filter: { labels: { hasAll: ['new', [MARK]] } } }),
      await ask(
        ADMIN_GRAPHQL,
        `{ samples(filter: { labels: { hasAny: ["${MARK}"] } }) { items { id } } }`,
      ),
    ];
    for (const answer of answers) {
      expect(
        answer.status === 400 || answer.status === 422 || answer.body.errors !== undefined,
      ).toBe(true);
      expect(JSON.stringify(answer.body)).not.toContain(MARK);
    }
  });
});

describe('options with a quote, a comma, braces, a backslash and the word NULL (ADR 0181)', () => {
  let id = '';

  beforeAll(async () => {
    // One document that holds every one of them, and one that holds none.
    const all = await send('POST', SAMPLES, { name: 'opasne opcije', marks: HOSTILE });
    expect(all.status).toBe(201);
    ({ id } = document(all));
    expect(document(all).marks).toEqual(HOSTILE);
    await publish(id);
    const none = await send('POST', SAMPLES, { name: 'bez opasnih' });
    await publish(document(none).id);
  });

  test('are read back element for element, through REST and GraphQL, in the working state and in what is public', async () => {
    for (const path of [SAMPLES, PUBLIC]) {
      expect(document(await server.call(`${path}/${id}`)).marks).toEqual(HOSTILE);
    }
    for (const path of [ADMIN_GRAPHQL, PUBLIC_GRAPHQL]) {
      const asked = await ask(path, 'query($id: ID!) { samplesById(id: $id) { marks } }', { id });
      expect(asked.body.data).toEqual({ samplesById: { marks: HOSTILE } });
    }
  });

  test('each is written by itself through a variable and through a literal, and is one element', async () => {
    for (const option of HOSTILE) {
      const variable = made(
        await createByVariable({ marks: [option, 'NULL'].slice(0, option === 'NULL' ? 1 : 2) }),
      );
      expect((variable.marks as string[])[0], option).toBe(option);
      const literal = made(await createByLiteral(`marks: [${JSON.stringify(option)}]`));
      expect(literal.marks, option).toEqual([option]);
    }
  });

  test.each(HOSTILE)(
    '%j: each of the three operators finds the document, through REST and GraphQL, admin and delivery',
    async (option) => {
      const other = HOSTILE.find((one) => one !== option) ?? '';
      const questions = [{ has: option }, { hasAll: [option, other] }, { hasAny: [option] }];
      for (const marks of questions) {
        for (const path of [SAMPLES, PUBLIC]) {
          const found = await server.call(`${path}?limit=100&${filter({ marks })}`);
          expect(found.status, JSON.stringify(marks)).toBe(200);
          expect(
            (found.body.data as Sample[]).map((sample) => sample.id),
            JSON.stringify(marks),
          ).toContain(id);
          // And nothing that holds no such option.
          for (const sample of found.body.data as Sample[]) {
            expect(sample.marks, JSON.stringify(marks)).toContain(option);
          }
        }
        for (const path of [ADMIN_GRAPHQL, PUBLIC_GRAPHQL]) {
          const found = await ask(
            path,
            'query($filter: SampleFilter) { samples(filter: $filter, limit: 100) { items { id marks } } }',
            { filter: { marks } },
          );
          expect(found.body.errors, JSON.stringify(marks)).toBeUndefined();
          const { items } = (found.body.data as { samples: { items: Sample[] } }).samples;
          expect(items.map((sample) => sample.id)).toContain(id);
          for (const sample of items) expect(sample.marks).toContain(option);
        }
      }
    },
  );

  test('a part of an option, or two options joined as the text of an array would join them, is no option', async () => {
    for (const value of ['one', 'two', 'one,two,{curly}', 'null', '"NULL"', 'say hi', '{curly']) {
      const found = await server.call(`${SAMPLES}?${filter({ marks: { has: value } })}`);
      expect(found.status, value).toBe(400);
      expect(problems(found), value).toEqual(['filter.marks.has: option']);
    }
  });
});

describe('a filter by a list (ADR 0182)', () => {
  /** By name: the labels, and the channels in Croatian and in English. */
  const ROWS: readonly (readonly [string, string[] | null, string[] | null, string[] | null])[] = [
    ['f-a', ['new'], ['web'], ['print']],
    ['f-b', ['sale', 'new'], ['newsletter', 'web'], null],
    ['f-c', ['eco', 'sale'], null, ['newsletter']],
    ['f-d', ['eco'], ['print'], null],
    // No list at all.
    ['f-e', null, null, null],
  ];
  const OURS = { name: { in: ROWS.map(([name]) => name) } };

  beforeAll(async () => {
    for (const [name, labels, channels, english] of ROWS) {
      const created = document(await send('POST', SAMPLES, { name, labels, channels }));
      if (english !== null) {
        const translated = await send(
          'PATCH',
          `${SAMPLES}/${created.id}?locale=en`,
          { channels: english },
          { 'if-match': '"1"' },
        );
        expect(translated.status).toBe(200);
      }
      await publish(created.id, english === null ? 1 : 2);
    }
  }, 60_000);

  /** The names a filter finds, through REST and through GraphQL: the two must say the same. */
  async function found(
    api: 'admin' | 'delivery',
    asked: Record<string, unknown>,
    more: { locale?: string; fallback?: boolean } = {},
  ): Promise<string[]> {
    const whole = { and: [OURS, asked] };
    const parameters = [
      filter(whole),
      'sort=name',
      'limit=100',
      ...(more.locale === undefined ? [] : [`locale=${more.locale}`]),
      ...(more.fallback === true ? ['fallback=true'] : []),
    ].join('&');
    const rest = await server.call(`${api === 'admin' ? SAMPLES : PUBLIC}?${parameters}`);
    expect(rest.status, JSON.stringify(asked)).toBe(200);
    const names = (rest.body.data as Sample[]).map((sample) => sample.name);

    const graphql = await ask(
      api === 'admin' ? ADMIN_GRAPHQL : PUBLIC_GRAPHQL,
      'query($filter: SampleFilter, $locale: String, $fallback: Boolean) { samples(filter: $filter, locale: $locale, fallback: $fallback, sort: [{ field: name, direction: asc }], limit: 100) { items { name } } }',
      { filter: whole, ...more },
    );
    expect(graphql.body.errors, JSON.stringify(asked)).toBeUndefined();
    expect(
      (graphql.body.data as { samples: { items: Sample[] } }).samples.items.map(
        (sample) => sample.name,
      ),
      JSON.stringify(asked),
    ).toEqual(names);
    return names;
  }

  test.each(['admin', 'delivery'] as const)(
    '%s: "has", "hasAll" and "hasAny", through REST and GraphQL alike',
    async (api) => {
      expect(await found(api, { labels: { has: 'new' } })).toEqual(['f-a', 'f-b']);
      expect(await found(api, { labels: { has: 'eco' } })).toEqual(['f-c', 'f-d']);
      expect(await found(api, { labels: { hasAll: ['new', 'sale'] } })).toEqual(['f-b']);
      expect(await found(api, { labels: { hasAll: ['sale', 'new'] } })).toEqual(['f-b']);
      expect(await found(api, { labels: { hasAll: ['new', 'eco'] } })).toEqual([]);
      expect(await found(api, { labels: { hasAny: ['new', 'eco'] } })).toEqual([
        'f-a',
        'f-b',
        'f-c',
        'f-d',
      ]);
      expect(await found(api, { labels: { hasAny: ['sale'] } })).toEqual(['f-b', 'f-c']);
      expect(await found(api, { labels: { has: 'sale', hasAny: ['eco'] } })).toEqual(['f-c']);
    },
  );

  test.each(['admin', 'delivery'] as const)(
    '%s: "not" leaves out the document without a list, as NOT does in SQL, and "null" finds it',
    async (api) => {
      expect(await found(api, { not: { labels: { has: 'new' } } })).toEqual(['f-c', 'f-d']);
      expect(await found(api, { not: { labels: { hasAny: ['new', 'eco'] } } })).toEqual([]);
      expect(await found(api, { not: { labels: { hasAll: ['new', 'sale'] } } })).toEqual([
        'f-a',
        'f-c',
        'f-d',
      ]);
      expect(await found(api, { labels: { null: true } })).toEqual(['f-e']);
      expect(
        await found(api, { or: [{ not: { labels: { has: 'new' } } }, { labels: { null: true } }] }),
      ).toEqual(['f-c', 'f-d', 'f-e']);
    },
  );

  test.each(['admin', 'delivery'] as const)(
    '%s: a localized list is asked in the locale of the request, and with fallback by the list a reader sees',
    async (api) => {
      expect(await found(api, { channels: { has: 'web' } })).toEqual(['f-a', 'f-b']);
      expect(await found(api, { channels: { has: 'web' } }, { locale: 'en' })).toEqual([]);
      expect(await found(api, { channels: { has: 'print' } }, { locale: 'en' })).toEqual(['f-a']);
      expect(await found(api, { channels: { null: true } }, { locale: 'en' })).toEqual([
        'f-b',
        'f-d',
        'f-e',
      ]);
      // With fallback "f-a" shows its English list, so its Croatian "web" is not seen.
      const en = { locale: 'en', fallback: true };
      expect(await found(api, { channels: { has: 'web' } }, en)).toEqual(['f-b']);
      expect(await found(api, { channels: { hasAny: ['print', 'newsletter'] } }, en)).toEqual([
        'f-a',
        'f-b',
        'f-c',
        'f-d',
      ]);
      expect(await found(api, { channels: { hasAll: ['web', 'newsletter'] } }, en)).toEqual([
        'f-b',
      ]);
      expect(await found(api, { not: { channels: { has: 'print' } } }, en)).toEqual(['f-b', 'f-c']);
      expect(await found(api, { channels: { null: true } }, en)).toEqual(['f-e']);
    },
  );

  test('what a filter refuses, through REST: the rule, at the operator', async () => {
    const cases: [unknown, string][] = [
      [{ has: 'gone' }, 'filter.labels.has: option'],
      [{ has: 5 }, 'filter.labels.has: type'],
      [{ has: ['new'] }, 'filter.labels.has: type'],
      [{ hasAll: 'new' }, 'filter.labels.hasAll: notAList'],
      [{ hasAny: '{new,sale}' }, 'filter.labels.hasAny: notAList'],
      [{ hasAny: [] }, 'filter.labels.hasAny: empty'],
      [{ hasAll: [] }, 'filter.labels.hasAll: empty'],
      [{ hasAll: ['new', ['sale']] }, 'filter.labels.hasAll[1]: type'],
      [{ hasAny: ['new', 'sale', 'eco', 'new'] }, 'filter.labels.hasAny: tooManyValues'],
      [{ eq: 'new' }, 'filter.labels.eq: unknownOperator'],
      [{ in: ['new'] }, 'filter.labels.in: unknownOperator'],
    ];
    for (const [labels, problem] of cases) {
      for (const path of [SAMPLES, PUBLIC]) {
        const answer = await server.call(`${path}?${filter({ labels })}`);
        expect(answer.status, JSON.stringify(labels)).toBe(400);
        expect(answer.body.code).toBe('VALIDATION_FAILED');
        expect(problems(answer), JSON.stringify(labels)).toEqual([problem]);
      }
    }
  });

  test('what a filter refuses, through GraphQL: by the data layer with the same rule, or by the schema before anything runs', async () => {
    const byTheDataLayer: [unknown, string][] = [
      [{ has: 'gone' }, 'filter.labels.has: option'],
      [{ hasAny: [] }, 'filter.labels.hasAny: empty'],
      [{ hasAll: [] }, 'filter.labels.hasAll: empty'],
      [{ hasAny: ['new', 'sale', 'eco', 'new'] }, 'filter.labels.hasAny: tooManyValues'],
      // One value where a list is asked is a list of it (ADR 0182), and "{new,sale}" is no option.
      [{ hasAny: '{new,sale}' }, 'filter.labels.hasAny[0]: option'],
    ];
    for (const [labels, problem] of byTheDataLayer) {
      for (const path of [ADMIN_GRAPHQL, PUBLIC_GRAPHQL]) {
        const answer = await ask(path, LIST, { filter: { labels } });
        expect(answer.body.errors?.[0]?.extensions.code, JSON.stringify(labels)).toBe(
          'VALIDATION_FAILED',
        );
        expect(graphqlProblems(answer), JSON.stringify(labels)).toEqual([problem]);
      }
    }
    for (const labels of [
      { has: 5 },
      { has: ['new'] },
      { hasAll: ['new', ['sale']] },
      { hasAll: ['new', 5] },
      { eq: 'new' },
      { in: ['new'] },
    ]) {
      const answer = await ask(ADMIN_GRAPHQL, LIST, { filter: { labels } });
      expect(answer.status, JSON.stringify(labels)).toBe(422);
      expect(answer.body.errors?.[0]?.extensions, JSON.stringify(labels)).toMatchObject({
        code: 'VALIDATION_FAILED',
        rule: 'operation',
      });
    }
  });

  test('one value for "hasAny" and "hasAll": REST refuses it as no list, and GraphQL answers as for a list of one (a known difference, ADR 0182)', async () => {
    for (const operator of ['hasAny', 'hasAll']) {
      const rest = await server.call(`${SAMPLES}?${filter({ labels: { [operator]: 'new' } })}`);
      expect(problems(rest)).toEqual([`filter.labels.${operator}: notAList`]);
      const graphql = await ask(ADMIN_GRAPHQL, LIST, {
        filter: { and: [OURS, { labels: { [operator]: 'new' } }] },
      });
      expect(
        (graphql.body.data as { samples: { items: Sample[] } }).samples.items
          .map((sample) => sample.name)
          .sort(),
      ).toEqual(['f-a', 'f-b']);
    }
  });

  test('a list orders no list of documents, in REST and in the schema of GraphQL', async () => {
    const rest = await server.call(`${SAMPLES}?sort=labels`);
    expect(rest.status).toBe(400);
    expect(problems(rest)).toEqual(['sort[0].field: notSortable']);
    const names = await ask(
      ADMIN_GRAPHQL,
      '{ __type(name: "SampleSortField") { enumValues { name } } }',
    );
    const sortable = (
      names.body.data as { __type: { enumValues: { name: string }[] } }
    ).__type.enumValues.map((value) => value.name);
    expect(sortable).toContain('name');
    for (const field of ['labels', 'marks', 'flags', 'channels']) {
      expect(sortable).not.toContain(field);
    }
  });
});

describe('the schema of GraphQL (ADR 0181, 0182)', () => {
  const TYPE = 'type { kind name ofType { kind name ofType { kind name } } }';

  test('the field is a list of strings that are never null, in the type and in the inputs, and its filter has the three operators and "null"', async () => {
    const asked = await ask(
      ADMIN_GRAPHQL,
      `{ sample: __type(name: "Sample") { fields { name ${TYPE} } }
         create: __type(name: "SampleCreateInput") { inputFields { name ${TYPE} } }
         filter: __type(name: "SampleFilter") { inputFields { name type { name } } }
         list: __type(name: "EnumListFilter") { inputFields { name ${TYPE} } } }`,
    );
    const data = asked.body.data as Record<
      string,
      {
        fields?: { name: string; type: unknown }[];
        inputFields?: { name: string; type: unknown }[];
      }
    >;
    const LIST_OF_STRINGS = {
      kind: 'LIST',
      name: null,
      ofType: { kind: 'NON_NULL', name: null, ofType: { kind: 'SCALAR', name: 'String' } },
    };
    const of = (type: string, name: string): unknown =>
      (data[type]?.fields ?? data[type]?.inputFields ?? []).find((one) => one.name === name)?.type;
    for (const field of ['labels', 'marks', 'flags', 'channels']) {
      expect(of('sample', field), field).toEqual(LIST_OF_STRINGS);
      expect(of('create', field), field).toEqual(LIST_OF_STRINGS);
      expect(of('filter', field), field).toEqual({ name: 'EnumListFilter' });
    }
    // An enum of one value keeps its own.
    expect(of('filter', 'kind')).toEqual({ name: 'EnumFilter' });
    expect(data['list']?.inputFields).toEqual([
      { name: 'has', type: { kind: 'SCALAR', name: 'String', ofType: null } },
      { name: 'hasAny', type: LIST_OF_STRINGS },
      { name: 'hasAll', type: LIST_OF_STRINGS },
      { name: 'null', type: { kind: 'SCALAR', name: 'Boolean', ofType: null } },
    ]);
  });
});

describe('a private list (ADR 0079, 0181)', () => {
  let id = '';

  beforeAll(async () => {
    const created = await send('POST', SAMPLES, {
      name: 'privatna lista',
      flags: ['legal', 'urgent'],
    });
    expect(created.status).toBe(201);
    ({ id } = document(created));
    await publish(id);
  });

  test('the admin API answers and filters by it', async () => {
    expect(document(await server.call(`${SAMPLES}/${id}`)).flags).toEqual(['legal', 'urgent']);
    const found = await server.call(
      `${SAMPLES}?${filter({ flags: { hasAll: ['urgent', 'legal'] } })}`,
    );
    expect((found.body.data as Sample[]).map((sample) => sample.id)).toEqual([id]);
  });

  test('the delivery API has no such member, in REST or in GraphQL', async () => {
    const read = await server.call(`${PUBLIC}/${id}`);
    expect(read.status).toBe(200);
    expect(Object.keys(document(read))).not.toContain('flags');
    expect(JSON.stringify((await server.call(`${PUBLIC}?limit=100`)).body)).not.toContain('urgent');

    const field = await ask(PUBLIC_GRAPHQL, '{ samples { items { name flags } } }');
    expect(field.status).toBe(422);
    const types = await ask(
      PUBLIC_GRAPHQL,
      '{ sample: __type(name: "Sample") { fields { name } } filter: __type(name: "SampleFilter") { inputFields { name } } }',
    );
    expect(JSON.stringify(types.body.data)).toContain('"labels"');
    expect(JSON.stringify(types.body.data)).not.toContain('flags');
  });

  test('a filter of the delivery API by it is refused exactly as one by a field that does not exist', async () => {
    for (const operators of [
      { has: 'legal' },
      { hasAny: ['legal'] },
      { hasAll: ['legal'] },
      { null: false },
    ]) {
      const secret = await server.call(`${PUBLIC}?${filter({ flags: operators })}`);
      const nothing = await server.call(`${PUBLIC}?${filter({ nothing: operators })}`);
      expect(secret.status).toBe(400);
      expect(problems(secret)).toEqual(['filter.flags: unknownField']);
      expect(problems(nothing)).toEqual(['filter.nothing: unknownField']);
      // Word for word, but for the name that was asked.
      expect(JSON.stringify(secret.body.details).replaceAll('flags', 'nothing')).toBe(
        JSON.stringify(nothing.body.details),
      );

      const asked = await ask(PUBLIC_GRAPHQL, LIST, { filter: { flags: operators } });
      const unknown = await ask(PUBLIC_GRAPHQL, LIST, { filter: { nothing: operators } });
      expect(asked.status).toBe(422);
      expect(asked.body.errors?.[0]?.extensions).toEqual({
        ...unknown.body.errors?.[0]?.extensions,
        requestId: asked.body.errors?.[0]?.extensions.requestId,
      });
    }
  });
});
