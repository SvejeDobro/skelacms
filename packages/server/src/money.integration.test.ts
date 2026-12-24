import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// Money over HTTP (plan repository, ADR 0149, 0168, 0170), on the server as
// the command starts it: an object of an amount and a currency through
// REST and through GraphQL, in a write, a read, a filter by its parts, a
// sort and a cursor. **Both transports hand the data layer the same value
// and answer with the same problems**, and a value written in a GraphQL
// document is judged as one sent in a variable. What the data layer does
// with money is held in the core (money.integration.test.ts).
//
// Of the samples, "price" is in EUR, from 0 to 99999999 cents; "fee" is in
// EUR, JPY or BHD.

const SAMPLES = '/admin/api/samples';
const GRAPHQL = '/admin/api/graphql';
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

/** Three published samples. As texts the amounts would be ordered 2150, 5, 999. */
const PRICES = ['5', '999', '2150'];
const FEES = [
  { amount: '500', currency: 'EUR' },
  { amount: '500', currency: 'JPY' },
  { amount: '2', currency: 'BHD' },
];
/** The filter that finds only them. */
const OURS = { rank: { in: [0, 1, 2] } };

let server: RunningServer;
const ids: string[] = [];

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
const prices = (answer: Answer): unknown[] =>
  (answer.body.data as { price: { amount: string } | null }[]).map(
    (sample) => sample.price?.amount ?? null,
  );
const listed = (answer: Answer): unknown[] =>
  (
    (answer.body.data as Record<string, { items: { price: unknown }[] } | undefined>)['samples']
      ?.items ?? []
  ).map((sample) => sample.price);
const total = async (): Promise<number> =>
  ((await server.call(`${SAMPLES}?limit=100`)).body.data as unknown[]).length;

beforeAll(async () => {
  server = await startTestServer('skelatest_moneyhttp');
  for (const [index, amount] of PRICES.entries()) {
    const created = await send('POST', SAMPLES, {
      name: `cijena ${String(index)}`,
      rank: index,
      price: { amount, currency: 'EUR' },
      fee: FEES[index],
    });
    expect(created.status).toBe(201);
    const { id } = created.body.data as { id: string };
    ids.push(id);
    const published = await send('POST', `${SAMPLES}/${id}/publish`, undefined, {
      'if-match': '"1"',
    });
    expect(published.status).toBe(200);
  }
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

/** What is no price, the place of the problem in the value, and the rule. */
const NOT_PRICES: readonly (readonly [string, unknown, string])[] = [
  ['a text', '2150 EUR', 'price: type'],
  ['a number', 2150, 'price: type'],
  ['a list', [{ amount: '2150', currency: 'EUR' }], 'price: type'],
  ['an amount that is a number', { amount: 2150, currency: 'EUR' }, 'price.amount: type'],
  ['an amount with decimals', { amount: '21.50', currency: 'EUR' }, 'price.amount: format'],
  ['an amount with a comma', { amount: '21,50', currency: 'EUR' }, 'price.amount: format'],
  ['an amount with an exponent', { amount: '2e3', currency: 'EUR' }, 'price.amount: format'],
  [
    'an amount past 2^53 - 1',
    { amount: '9007199254740992', currency: 'EUR' },
    'price.amount: range',
  ],
  ['an amount below the limit', { amount: '-1', currency: 'EUR' }, 'price.amount: min'],
  ['an amount above the limit', { amount: '100000000', currency: 'EUR' }, 'price.amount: max'],
  [
    'a currency the field does not have',
    { amount: '1', currency: 'USD' },
    'price.currency: option',
  ],
  ['a currency in small letters', { amount: '1', currency: 'eur' }, 'price.currency: option'],
  ['no currency', { amount: '1' }, 'price.currency: required'],
  ['no amount', { currency: 'EUR' }, 'price.amount: required'],
  ['a member too many', { amount: '1', currency: 'EUR', cents: 1 }, 'price: unknownMember'],
];

describe('REST', () => {
  test('money is an object of two strings in the answer, in the admin and in delivery', async () => {
    for (const path of [SAMPLES, '/api/samples']) {
      const read = await server.call(`${path}/${ids[2] ?? ''}`);
      expect(read.body.data).toMatchObject({
        price: { amount: '2150', currency: 'EUR' },
        fee: { amount: '2', currency: 'BHD' },
      });
    }
  });

  test('the largest amount there is comes back digit for digit, and null takes a value away', async () => {
    const amount = '9007199254740991';
    const created = await send('POST', SAMPLES, {
      name: 'najveći',
      rank: -1,
      fee: { amount, currency: 'JPY' },
    });
    expect(created.status).toBe(201);
    const document = created.body.data as { id: string; fee: unknown; price: unknown };
    expect(document.fee).toEqual({ amount, currency: 'JPY' });
    expect(document.price).toBeNull();
    // As text in the body too: no parser of JSON on the way made a number of it.
    const read = await server.call(`${SAMPLES}/${document.id}`);
    expect((read.body.data as { fee: unknown }).fee).toEqual({ amount, currency: 'JPY' });

    const cleared = await send(
      'PATCH',
      `${SAMPLES}/${document.id}`,
      { fee: null },
      { 'if-match': '"1"' },
    );
    expect(cleared.status).toBe(200);
    expect((cleared.body.data as { fee: unknown }).fee).toBeNull();
  });

  test.each(NOT_PRICES)(
    'a create with %s is VALIDATION_FAILED at its place, and nothing is written',
    async (_what, price, problem) => {
      const before = await total();
      const answer = await send('POST', SAMPLES, { name: 'ne', price });

      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(problems(answer)).toEqual([problem]);
      expect(answer.body.details?.problems?.[0]?.field).toBe('price');
      expect(await total()).toBe(before);
    },
  );

  test('no answer repeats what was sent, and a key that is never accepted is refused wherever it stands', async () => {
    const secret = await send('POST', SAMPLES, {
      name: 'ne',
      price: { amount: 'tajna-lozinka', currency: 'tajni-kod', 'tajni-kljuc': 1 },
    });
    expect(secret.status).toBe(400);
    expect(JSON.stringify(secret.body)).not.toContain('tajn');

    for (const body of [
      '{"name":"ne","price":{"amount":"1","currency":"EUR","__proto__":{"a":1}}}',
      '{"name":"ne","price":{"amount":"1","currency":"EUR","constructor":{"a":1}}}',
      '{"name":"ne","price":{"amount":{"prototype":1},"currency":"EUR"}}',
    ]) {
      const answer = await server.call(SAMPLES, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      expect(answer.status, body).toBe(400);
      expect(JSON.stringify(answer.body), body).not.toMatch(/__proto__|constructor|prototype/);
    }
  });

  test('an update that is refused leaves the value and the version', async () => {
    const id = ids[0] ?? '';
    const answer = await send(
      'PATCH',
      `${SAMPLES}/${id}`,
      { price: { amount: '5.00', currency: 'EUR' } },
      { 'if-match': '"1"' },
    );

    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['price.amount: format']);
    expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({
      price: { amount: '5', currency: 'EUR' },
      _version: 1,
    });
  });

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter compares amounts as numbers, a sort orders them as numbers, and a cursor carries one',
    async (path) => {
      const sorted = await server.call(`${path}?${filter(OURS)}&sort=price`);
      expect(sorted.status).toBe(200);
      expect(prices(sorted)).toEqual(['5', '999', '2150']);
      const down = await server.call(`${path}?${filter(OURS)}&sort=-price`);
      expect(prices(down)).toEqual(['2150', '999', '5']);

      const below = await server.call(
        `${path}?${filter({ ...OURS, price: { amount: { lt: '999' } } })}`,
      );
      expect(prices(below)).toEqual(['5']);
      const from = await server.call(
        `${path}?${filter({ ...OURS, price: { amount: { gte: '999' }, currency: { eq: 'EUR' } } })}&sort=price`,
      );
      expect(prices(from)).toEqual(['999', '2150']);
      const yen = await server.call(
        `${path}?${filter({ ...OURS, fee: { currency: { eq: 'JPY' }, amount: { lte: '500' } } })}`,
      );
      expect(prices(yen)).toEqual(['999']);
      const set = await server.call(
        `${path}?${filter({ ...OURS, price: { null: false } })}&sort=price`,
      );
      expect(prices(set)).toEqual(['5', '999', '2150']);

      const first = await server.call(`${path}?${filter(OURS)}&sort=price&limit=2`);
      expect(prices(first)).toEqual(['5', '999']);
      const after = encodeURIComponent(first.body.nextCursor ?? '');
      const second = await server.call(`${path}?${filter(OURS)}&sort=price&limit=2&after=${after}`);
      expect(prices(second)).toEqual(['2150']);
    },
  );

  test.each(['/api/samples', SAMPLES])(
    '%s: a question that has no answer is refused, and reaches no database',
    async (path) => {
      const refused = async (query: string): Promise<string[]> => {
        const answer = await server.call(`${path}?${query}`);
        expect(answer.status, query).toBe(400);
        expect(answer.body.code, query).toBe('VALIDATION_FAILED');
        return problems(answer);
      };
      // An amount across currencies.
      expect(await refused(filter({ fee: { amount: { lt: '600' } } }))).toEqual([
        'filter.fee.amount: currency',
      ]);
      expect(await refused(filter({ price: { amount: { lt: 600 } } }))).toEqual([
        'filter.price.amount.lt: type',
      ]);
      expect(await refused(filter({ price: { amount: { lt: '6.00' } } }))).toEqual([
        'filter.price.amount.lt: format',
      ]);
      expect(await refused(filter({ price: { currency: { eq: 'USD' } } }))).toEqual([
        'filter.price.currency.eq: option',
      ]);
      expect(await refused(filter({ price: { eq: { amount: '5', currency: 'EUR' } } }))).toEqual([
        'filter.price.eq: unknownOperator',
      ]);
      expect(await refused('sort=fee')).toEqual(['sort[0].field: notSortable']);
    },
  );
});

describe('GraphQL', () => {
  const CREATE =
    'mutation($data: SampleCreateInput!) { createSample(data: $data) { name price { amount currency } fee { amount currency } } }';
  const LIST =
    'query($filter: SampleFilter) { samples(filter: $filter, sort: [{ field: price, direction: asc }]) { items { price { amount currency } } } }';
  const eur = (amount: string) => ({ amount, currency: 'EUR' });

  test('money is the type Money in a document and MoneyInput in a mutation, with both members required strings', async () => {
    const types = await ask(
      GRAPHQL,
      `{ money: __type(name: "Money") { kind fields { name type { kind ofType { name } } } }
         input: __type(name: "MoneyInput") { kind inputFields { name type { kind ofType { name } } } }
         filter: __type(name: "MoneyFilter") { inputFields { name type { name } } }
         amount: __type(name: "MoneyAmountFilter") { inputFields { name } }
         currency: __type(name: "MoneyCurrencyFilter") { inputFields { name } } }`,
    );
    expect(types.body.errors).toBeUndefined();
    const members = [
      { name: 'amount', type: { kind: 'NON_NULL', ofType: { name: 'String' } } },
      { name: 'currency', type: { kind: 'NON_NULL', ofType: { name: 'String' } } },
    ];
    expect(types.body.data).toEqual({
      money: { kind: 'OBJECT', fields: members },
      input: { kind: 'INPUT_OBJECT', inputFields: members },
      filter: {
        inputFields: [
          { name: 'amount', type: { name: 'MoneyAmountFilter' } },
          { name: 'currency', type: { name: 'MoneyCurrencyFilter' } },
          { name: 'null', type: { name: 'Boolean' } },
        ],
      },
      amount: {
        inputFields: ['eq', 'ne', 'in', 'lt', 'lte', 'gt', 'gte'].map((name) => ({ name })),
      },
      currency: { inputFields: ['eq', 'ne', 'in'].map((name) => ({ name })) },
    });
  });

  test('the delivery schema reads money and has no input for it', async () => {
    const types = await ask(
      '/api/graphql',
      '{ money: __type(name: "Money") { kind } input: __type(name: "MoneyInput") { kind } }',
    );
    // Introspection is open on the test server; in production it is refused (ADR 0122).
    expect(types.body.data).toEqual({ money: { kind: 'OBJECT' }, input: null });

    const delivered = await ask(
      '/api/graphql',
      'query($id: ID!) { samplesById(id: $id) { price { amount currency } fee { amount currency } } }',
      { id: ids[1] },
    );
    expect((delivered.body.data as { samplesById: unknown }).samplesById).toEqual({
      price: eur('999'),
      fee: { amount: '500', currency: 'JPY' },
    });
  });

  test('a value in a variable and the same value written in the document are stored the same', async () => {
    const variable = await ask(GRAPHQL, CREATE, {
      data: { name: 'u varijabli', rank: -2, price: eur('1200'), fee: null },
    });
    expect(variable.body.errors).toBeUndefined();
    expect((variable.body.data as { createSample: unknown }).createSample).toEqual({
      name: 'u varijabli',
      price: eur('1200'),
      fee: null,
    });

    const literal = await ask(
      GRAPHQL,
      'mutation { createSample(data: { name: "u dokumentu", rank: -3, price: { amount: "1200", currency: "EUR" } }) { name price { amount currency } fee { amount currency } } }',
    );
    expect(literal.body.errors).toBeUndefined();
    expect((literal.body.data as { createSample: unknown }).createSample).toEqual({
      name: 'u dokumentu',
      price: eur('1200'),
      fee: null,
    });
  });

  /** What GraphQL itself lets through as a MoneyInput: two strings. The data layer judges them. */
  const JUDGED_BY_THE_DATA_LAYER = NOT_PRICES.filter(([, price]) => {
    if (typeof price !== 'object' || price === null || Array.isArray(price)) return false;
    const { amount, currency, ...more } = price as Record<string, unknown>;
    return (
      typeof amount === 'string' && typeof currency === 'string' && Object.keys(more).length === 0
    );
  });

  test('the cases the data layer judges are the ones about the amount and the currency', () => {
    expect(JUDGED_BY_THE_DATA_LAYER.map(([, , problem]) => problem)).toEqual([
      'price.amount: format',
      'price.amount: format',
      'price.amount: format',
      'price.amount: range',
      'price.amount: min',
      'price.amount: max',
      'price.currency: option',
      'price.currency: option',
    ]);
  });

  test.each(JUDGED_BY_THE_DATA_LAYER)(
    'a mutation with %s is refused as REST refuses it, in a variable and in the document alike, and nothing is written',
    async (_what, price, problem) => {
      const before = await total();
      const { amount, currency } = price as { amount: string; currency: string };

      const variable = await ask(GRAPHQL, CREATE, { data: { name: 'ne', price } });
      const literal = await ask(
        GRAPHQL,
        `mutation { createSample(data: { name: "ne", price: { amount: ${JSON.stringify(amount)}, currency: ${JSON.stringify(currency)} } }) { name } }`,
      );

      for (const answer of [variable, literal]) {
        const [error] = answer.body.errors ?? [];
        expect(error?.extensions.code).toBe('VALIDATION_FAILED');
        expect(graphqlProblems(answer)).toEqual([problem]);
      }
      // The same problems, member for member.
      expect(literal.body.errors?.[0]?.extensions.details).toEqual(
        variable.body.errors?.[0]?.extensions.details,
      );
      expect(await total()).toBe(before);
    },
  );

  test('what is no MoneyInput is refused by the schema, in a variable and in the document: nothing is converted', async () => {
    const rule = (answer: Answer): unknown => {
      const [error] = answer.body.errors ?? [];
      return [error?.extensions.code, error?.extensions.rule];
    };
    const before = await total();

    for (const price of [
      { amount: 2150, currency: 'EUR' },
      { amount: '2150' },
      { amount: '2150', currency: null },
      { amount: '1', currency: 'EUR', cents: 1 },
      '2150 EUR',
      2150,
    ]) {
      const answer = await ask(GRAPHQL, CREATE, { data: { name: 'ne', price } });
      expect(rule(answer), JSON.stringify(price)).toEqual(['VALIDATION_FAILED', 'operation']);
    }
    for (const price of [
      '{ amount: 2150, currency: "EUR" }',
      '{ amount: "2150" }',
      '{ amount: "2150", currency: EUR }',
      '{ amount: "1", currency: "EUR", cents: 1 }',
      '"2150 EUR"',
      '2150',
    ]) {
      const answer = await ask(
        GRAPHQL,
        `mutation { createSample(data: { name: "ne", price: ${price} }) { name } }`,
      );
      expect(rule(answer), price).toEqual(['VALIDATION_FAILED', 'document']);
    }
    expect(await total()).toBe(before);
  });

  test.each(['/api/graphql', GRAPHQL])(
    '%s: MoneyFilter goes by the parts, through the same check as REST',
    async (path) => {
      const below = await ask(path, LIST, {
        filter: { ...OURS, price: { amount: { lt: '999' } } },
      });
      expect(below.body.errors).toBeUndefined();
      expect(listed(below)).toEqual([eur('5')]);
      const between = await ask(path, LIST, {
        filter: { ...OURS, price: { amount: { gt: '5', lte: '2150' }, currency: { eq: 'EUR' } } },
      });
      expect(listed(between)).toEqual([eur('999'), eur('2150')]);
      const bahrain = await ask(path, LIST, {
        filter: { ...OURS, fee: { currency: { in: ['BHD'] } } },
      });
      expect(listed(bahrain)).toEqual([eur('2150')]);
      const written = await ask(
        path,
        '{ samples(filter: { rank: { in: [0, 1, 2] }, fee: { currency: { eq: "JPY" }, amount: { gte: "500" } } }) { items { price { amount currency } } } }',
      );
      expect(listed(written)).toEqual([eur('999')]);
      // A member that is null is a member that was left out (ADR 0126).
      const withNull = await ask(path, LIST, {
        filter: { ...OURS, price: { amount: { lt: '999', gt: null }, currency: null } },
      });
      expect(listed(withNull)).toEqual([eur('5')]);

      for (const [asked, problem] of [
        [{ fee: { amount: { lt: '600' } } }, 'filter.fee.amount: currency'],
        [{ price: { amount: { lt: '6.00' } } }, 'filter.price.amount.lt: format'],
        [{ price: { currency: { eq: 'USD' } } }, 'filter.price.currency.eq: option'],
      ] as const) {
        const answer = await ask(path, LIST, { filter: asked });
        expect(answer.body.errors?.[0]?.extensions.code).toBe('VALIDATION_FAILED');
        expect(graphqlProblems(answer)).toEqual([problem]);
      }
    },
  );

  test('a list is sorted by "price" and has no "fee" among its sort fields', async () => {
    const fields = await ask(
      GRAPHQL,
      '{ __type(name: "SampleSortField") { enumValues { name } } }',
    );
    const names = (
      fields.body.data as { __type: { enumValues: { name: string }[] } }
    ).__type.enumValues.map(({ name }) => name);
    expect(names).toContain('price');
    expect(names).not.toContain('fee');

    const down = await ask(
      GRAPHQL,
      'query($filter: SampleFilter) { samples(filter: $filter, sort: [{ field: price, direction: desc }], limit: 2) { items { price { amount } } nextCursor } }',
      { filter: OURS },
    );
    const page = (down.body.data as { samples: { items: unknown[]; nextCursor: string } }).samples;
    expect(page.items).toEqual([{ price: { amount: '2150' } }, { price: { amount: '999' } }]);
    const next = await ask(
      GRAPHQL,
      'query($filter: SampleFilter, $after: String) { samples(filter: $filter, sort: [{ field: price, direction: desc }], limit: 2, after: $after) { items { price { amount } } } }',
      { filter: OURS, after: page.nextCursor },
    );
    expect((next.body.data as { samples: { items: unknown[] } }).samples.items).toEqual([
      { price: { amount: '5' } },
    ]);
  });
});
