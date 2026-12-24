import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// The contract tests (plan repository, ADR 0017, 0021, 0058, 0085, 0099,
// 0124): one scenario, run once through REST and once through GraphQL, on
// the server as the command starts it and on a real database. What the two
// answer is compared step by step: the outcome, its code, its details and
// the document. A difference that is meant is in KNOWN_DIFFERENCES, with
// its reason. Any other difference fails.

/** In the private field of every document: never in an answer of the delivery API. */
const SECRET = 'SECRET-c0n7';
const MISSING = '018f4e9a-0000-7000-8000-000000000000';

type Api = 'admin' | 'delivery';
type Document = Record<string, unknown>;
interface Sort {
  readonly field: string;
  readonly direction: 'asc' | 'desc';
}
interface Query {
  readonly locale?: string;
  readonly fallback?: boolean;
  readonly filter?: unknown;
  readonly sort?: readonly Sort[];
  readonly limit?: number;
  readonly after?: string;
}

/** What a step came to, in words that are neither REST nor GraphQL. */
interface Outcome {
  /** The status of the response: compared with STATUSES, never between the two. */
  readonly status: number;
  /** 'OK', or the code of the refusal. */
  readonly code: string;
  readonly details?: unknown;
  /** Of a refusal GraphQL makes before it runs the operation (ADR 0124). */
  readonly rule?: string;
  /** null: a read found no document. */
  readonly document?: Document | null;
  readonly items?: readonly Document[];
  readonly nextCursor?: string | null;
}

interface Transport {
  /** In every slug and title this transport writes, so that the two do not collide. */
  readonly tag: string;
  create(data: Document, locale?: string): Promise<Outcome>;
  update(
    id: string,
    version: number | undefined,
    data: Document,
    locale?: string,
  ): Promise<Outcome>;
  publish(id: string, version: number | undefined): Promise<Outcome>;
  unpublish(id: string): Promise<Outcome>;
  read(api: Api, id: string, query?: Query): Promise<Outcome>;
  list(api: Api, query?: Query): Promise<Outcome>;
}

let server: RunningServer;

// --- REST ---------------------------------------------------------------------

const REST_PATH: Record<Api, string> = { admin: '/admin/api/articles', delivery: '/api/articles' };

function restOutcome(answer: Answer, of: 'document' | 'list'): Outcome {
  const { status, body } = answer;
  if (body.code !== undefined) {
    return {
      status,
      code: body.code,
      ...(body.details === undefined ? {} : { details: body.details }),
    };
  }
  return of === 'document'
    ? { status, code: 'OK', document: body.data as Document }
    : { status, code: 'OK', items: body.data as Document[], nextCursor: body.nextCursor ?? null };
}

function restParameters(query: Query): string {
  const parameters = new URLSearchParams();
  if (query.locale !== undefined) parameters.set('locale', query.locale);
  if (query.fallback !== undefined) parameters.set('fallback', String(query.fallback));
  if (query.filter !== undefined) parameters.set('filter', JSON.stringify(query.filter));
  if (query.sort !== undefined) {
    parameters.set(
      'sort',
      query.sort.map(({ field, direction }) => (direction === 'desc' ? '-' : '') + field).join(','),
    );
  }
  if (query.limit !== undefined) parameters.set('limit', String(query.limit));
  if (query.after !== undefined) parameters.set('after', query.after);
  const text = parameters.toString();
  return text === '' ? '' : '?' + text;
}

async function restWrite(
  method: string,
  path: string,
  version: number | undefined,
  body?: unknown,
): Promise<Outcome> {
  const answer = await server.call(path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(version === undefined ? {} : { 'if-match': '"' + String(version) + '"' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return restOutcome(answer, 'document');
}

const rest: Transport = {
  tag: 'viarest',
  create: (data, locale) =>
    restWrite(
      'POST',
      REST_PATH.admin + restParameters(locale === undefined ? {} : { locale }),
      undefined,
      data,
    ),
  update: (id, version, data, locale) =>
    restWrite(
      'PATCH',
      REST_PATH.admin + '/' + id + restParameters(locale === undefined ? {} : { locale }),
      version,
      data,
    ),
  publish: (id, version) => restWrite('POST', REST_PATH.admin + '/' + id + '/publish', version),
  unpublish: (id) => restWrite('POST', REST_PATH.admin + '/' + id + '/unpublish', undefined),
  read: async (api, id, query = {}) =>
    restOutcome(await server.call(REST_PATH[api] + '/' + id + restParameters(query)), 'document'),
  list: async (api, query = {}) =>
    restOutcome(await server.call(REST_PATH[api] + restParameters(query)), 'list'),
};

// --- GraphQL --------------------------------------------------------------------

const GRAPHQL_PATH: Record<Api, string> = { admin: '/admin/api/graphql', delivery: '/api/graphql' };
// Every field of the type, so that the document is the whole of what the API gives.
const FIELDS: Record<Api, string> = {
  admin:
    'id _createdAt _updatedAt _version _status _publishedAt title slug body status publishedOn internalNotes',
  delivery: 'id _createdAt _updatedAt _publishedAt title slug body status publishedOn',
};

async function graphql(
  api: Api,
  query: string,
  variables: Record<string, unknown>,
  field: string,
): Promise<Outcome> {
  // A variable that is not given is left out, as a parameter is in REST.
  const given = Object.fromEntries(
    Object.entries(variables).filter(([, value]) => value !== undefined),
  );
  const answer = await server.call(GRAPHQL_PATH[api], {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/graphql-response+json' },
    body: JSON.stringify({ query, variables: given }),
  });
  const { status, body } = answer;
  if (body.errors !== undefined) {
    const [error, ...more] = body.errors;
    if (error === undefined || more.length > 0) {
      throw new Error('One step is one error: ' + JSON.stringify(body.errors));
    }
    const { code, details, rule } = error.extensions;
    return {
      status,
      code,
      ...(details === undefined ? {} : { details }),
      ...(rule === undefined ? {} : { rule }),
    };
  }
  const value = (body.data as Record<string, unknown>)[field];
  if (field === 'articles') {
    const { items, nextCursor } = value as { items: Document[]; nextCursor: string | null };
    return { status, code: 'OK', items, nextCursor };
  }
  return { status, code: 'OK', document: value as Document | null };
}

const READ_ARGUMENTS = '$locale: String, $fallback: Boolean';
const viaGraphql: Transport = {
  tag: 'viagraphql',
  create: (data, locale) =>
    graphql(
      'admin',
      'mutation($data: ArticleCreateInput!, $locale: String) { createArticle(data: $data, locale: $locale) { ' +
        FIELDS.admin +
        ' } }',
      { data, locale },
      'createArticle',
    ),
  update: (id, version, data, locale) =>
    graphql(
      'admin',
      version === undefined
        ? 'mutation($id: ID!, $data: ArticleUpdateInput!, $locale: String) { updateArticle(id: $id, data: $data, locale: $locale) { ' +
            FIELDS.admin +
            ' } }'
        : 'mutation($id: ID!, $version: Int!, $data: ArticleUpdateInput!, $locale: String) { updateArticle(id: $id, version: $version, data: $data, locale: $locale) { ' +
            FIELDS.admin +
            ' } }',
      { id, version, data, locale },
      'updateArticle',
    ),
  publish: (id, version) =>
    graphql(
      'admin',
      version === undefined
        ? 'mutation($id: ID!) { publishArticle(id: $id) { ' + FIELDS.admin + ' } }'
        : 'mutation($id: ID!, $version: Int!) { publishArticle(id: $id, version: $version) { ' +
            FIELDS.admin +
            ' } }',
      { id, version },
      'publishArticle',
    ),
  unpublish: (id) =>
    graphql(
      'admin',
      'mutation($id: ID!) { unpublishArticle(id: $id) { ' + FIELDS.admin + ' } }',
      { id },
      'unpublishArticle',
    ),
  read: (api, id, query = {}) =>
    graphql(
      api,
      'query($id: ID!, ' +
        READ_ARGUMENTS +
        ') { articlesById(id: $id, locale: $locale, fallback: $fallback) { ' +
        FIELDS[api] +
        ' } }',
      { id, locale: query.locale, fallback: query.fallback },
      'articlesById',
    ),
  list: (api, query = {}) =>
    graphql(
      api,
      'query(' +
        READ_ARGUMENTS +
        ', $filter: ArticleFilter, $sort: [ArticleSort!], $limit: Int, $after: String) { articles(locale: $locale, fallback: $fallback, filter: $filter, sort: $sort, limit: $limit, after: $after) { items { ' +
        FIELDS[api] +
        ' } nextCursor } }',
      { ...query },
      'articles',
    ),
};

// --- The scenario -------------------------------------------------------------

type Trace = Record<string, Outcome>;

/** The id of the document of a step that must have given one. */
function idOf(outcome: Outcome): string {
  const id = outcome.document?.['id'];
  if (typeof id !== 'string') throw new Error('No document: ' + JSON.stringify(outcome));
  return id;
}

async function scenario(via: Transport): Promise<Trace> {
  const trace: Trace = {};
  const step = async (name: string, outcome: Promise<Outcome>): Promise<Outcome> => {
    trace[name] = await outcome;
    return trace[name];
  };
  const slug = (name: string): string => 'contract-' + via.tag + '-' + name;

  // Create.
  const one = idOf(
    await step(
      'create: every field',
      via.create({
        title: 'Prvi ' + via.tag,
        slug: slug('one'),
        body: 'A body',
        status: 'writing',
        publishedOn: '2026-05-01',
        internalNotes: SECRET,
      }),
    ),
  );
  const bare = idOf(
    await step(
      'create: a title only, the rest by default',
      via.create({ title: 'Samo naslov ' + via.tag }),
    ),
  );
  await step(
    'create: null is no value, as a field left out',
    via.create({ title: 'Null ' + via.tag, body: null, internalNotes: null }),
  );
  await step(
    'create: values the definition refuses',
    via.create({
      title: 'x'.repeat(300),
      slug: 'Not A Slug',
      status: 'nothing-like-it',
      publishedOn: '2026-02-30',
    }),
  );
  await step('create: no title', via.create({ slug: slug('untitled') }));
  await step(
    'create: a slug that is taken',
    via.create({ title: 'Opet ' + via.tag, slug: slug('one') }),
  );
  await step('create: a field that does not exist', via.create({ title: 'x', nothingLikeIt: 'x' }));
  await step('create: a system field', via.create({ title: 'x', _version: 7 }));
  await step('create: a locale the project does not have', via.create({ title: 'x' }, 'de'));

  // Update, with the version.
  await step(
    'update: null deletes, a field left out stays',
    via.update(one, 1, { body: null, title: 'Prvi, izmijenjen ' + via.tag }),
  );
  await step('update: a version that is no longer current', via.update(one, 1, { title: 'Stale' }));
  await step('update: a version from the future', via.update(one, 9, { title: 'Future' }));
  await step('update: no version', via.update(one, undefined, { title: 'No version' }));
  await step('update: a document that does not exist', via.update(MISSING, 1, { title: 'x' }));
  await step('update: an id that is no uuid', via.update('nothing-like-an-id', 1, { title: 'x' }));
  await step(
    'update: a value the definition refuses',
    via.update(one, 2, { status: 'nothing-like-it' }),
  );
  await step('update: a required field cannot be deleted', via.update(one, 2, { title: null }));
  await step('update: nothing', via.update(one, 2, {}));
  await step(
    'update: another locale',
    via.update(one, 3, { title: 'First ' + via.tag, slug: slug('one-en') }, 'en'),
  );
  await step('read: the working state', via.read('admin', one));
  await step('read: the working state in another locale', via.read('admin', one, { locale: 'en' }));

  // Publish, with the version.
  await step('delivery: a draft is not there', via.read('delivery', one));
  await step('publish: a version that is no longer current', via.publish(one, 1));
  await step('publish: no version', via.publish(one, undefined));
  await step('publish: a document that does not exist', via.publish(MISSING, 1));
  await step('publish: a document that is not ready', via.publish(bare, 1));
  await step('publish', via.publish(one, 4));
  await step('publish: again', via.publish(one, 4));
  await step(
    'update: after a publish the status is changed',
    via.update(one, 4, { title: 'Nije objavljeno ' + via.tag }),
  );

  // What the delivery API gives.
  await step('delivery: the document as it was published', via.read('delivery', one));
  await step('delivery: another locale', via.read('delivery', one, { locale: 'en' }));
  await step(
    'delivery: another locale, with fallback',
    via.read('delivery', one, { locale: 'en', fallback: true }),
  );
  await step(
    'delivery: a locale the project does not have',
    via.read('delivery', one, { locale: 'de' }),
  );
  await step('delivery: a document that does not exist', via.read('delivery', MISSING));
  await step('delivery: an id that is no uuid', via.read('delivery', 'nothing-like-an-id'));
  await step('read: the working state of a published document', via.read('admin', one));
  await step('read: a document that does not exist', via.read('admin', MISSING));

  // A slug another published document holds.
  await step('update: the slug moves on', via.update(one, 5, { slug: slug('moved') }));
  const other = idOf(
    await step(
      'create: with the slug that is still published',
      via.create({ title: 'Drugi ' + via.tag, slug: slug('one'), publishedOn: '2026-05-02' }),
    ),
  );
  await step('publish: a slug another published document holds', via.publish(other, 1));

  // Unpublish.
  await step('unpublish', via.unpublish(one));
  await step('unpublish: again', via.unpublish(one));
  await step('unpublish: a document that does not exist', via.unpublish(MISSING));
  await step('delivery: after an unpublish it is not there', via.read('delivery', one));
  await step('publish: the slug is free now', via.publish(other, 1));
  return trace;
}

// --- The lists ------------------------------------------------------------------

/** A filter nested so many deep: a condition is the first level. */
function nested(depth: number): unknown {
  let filter: unknown = { title: { eq: 'x' } };
  for (let level = 1; level < depth; level += 1) filter = { not: filter };
  return filter;
}
const conditions = (count: number): unknown => ({
  or: Array.from({ length: count }, (_, n) => ({ title: { eq: 'x' + String(n) } })),
});
const values = (count: number): unknown => ({
  slug: { in: Array.from({ length: count }, (_, n) => 'slug-' + String(n)) },
});

const QUERIES: Record<string, Query> = {
  'the default list': {},
  'a page of two': { limit: 2 },
  'the largest page': { limit: 100 },
  'sorted by title': { sort: [{ field: 'title', direction: 'asc' }] },
  'sorted by date, descending, then slug': {
    sort: [
      { field: 'publishedOn', direction: 'desc' },
      { field: 'slug', direction: 'asc' },
    ],
    limit: 3,
  },
  'sorted by three keys': {
    sort: [
      { field: 'status', direction: 'asc' },
      { field: 'publishedOn', direction: 'desc' },
      { field: 'title', direction: 'asc' },
    ],
  },
  'status is': { filter: { status: { eq: 'ready' } } },
  'status is one of': { filter: { status: { in: ['ready', 'idea'] } } },
  'status is not': { filter: { status: { ne: 'ready' } } },
  'title contains, whatever the case': { filter: { title: { contains: 'LIST' } } },
  'title contains the wildcards of LIKE as text': { filter: { title: { contains: '%_\\' } } },
  'slug starts with': { filter: { slug: { startsWith: 'list-' } } },
  'date from': { filter: { publishedOn: { gte: '2026-06-02' } } },
  'no body': { filter: { body: { null: true } } },
  'and, or, not': {
    filter: {
      and: [
        { or: [{ status: { eq: 'ready' } }, { status: { eq: 'writing' } }] },
        { not: { title: { startsWith: 'List C' } } },
      ],
    },
  },
  'the deepest filter': { filter: nested(5) },
  'the most conditions': { filter: conditions(50) },
  'the most values': { filter: values(100) },
  'by id': { filter: { id: { in: [MISSING] } } },
  'another locale': { locale: 'en', sort: [{ field: 'title', direction: 'asc' }] },
  'another locale, with fallback': {
    locale: 'en',
    fallback: true,
    sort: [{ field: 'title', direction: 'asc' }],
  },
  'another locale, filtered by the translation': {
    locale: 'en',
    filter: { title: { startsWith: 'list' } },
  },
  // Refused.
  'a limit of zero': { limit: 0 },
  'a limit over the largest': { limit: 101 },
  'a filter too deep': { filter: nested(6) },
  'too many conditions': { filter: conditions(51) },
  'too many values': { filter: values(101) },
  'a date that is none': { filter: { publishedOn: { eq: '2026-02-30' } } },
  // PostgreSQL has no year 0000; before ADR 0162 this reached it and came back as its error.
  'a time in the year 0000': { filter: { _updatedAt: { gt: '0000-01-01T00:00:00.000Z' } } },
  'a time in the year 1': { filter: { _updatedAt: { gt: '0001-01-01T00:00:00.000Z' } } },
  'an option the field does not have': { filter: { status: { eq: 'nothing-like-it' } } },
  'an id that is no uuid': { filter: { id: { eq: 'nothing-like-an-id' } } },
  'a locale the project does not have': { locale: 'de' },
  'a cursor that is none': { after: 'nothing-like-a-cursor' },
  'four sort keys': {
    sort: ['title', 'slug', 'status', 'publishedOn'].map((field) => ({ field, direction: 'asc' })),
  },
  'a sort key twice': {
    sort: [
      { field: 'title', direction: 'asc' },
      { field: 'title', direction: 'desc' },
    ],
  },
  'an empty and': { filter: { and: [] } },
  'an empty in': { filter: { status: { in: [] } } },
  'two operators on a field': { filter: { publishedOn: { gte: '2026-01-01', lt: '2027-01-01' } } },
  // What the GraphQL schema has no word for.
  'a filter on a field that does not exist': { filter: { nothingLikeIt: { eq: 'x' } } },
  'a filter on the private field': { filter: { internalNotes: { eq: SECRET } } },
  'an operator the type does not have': { filter: { title: { gt: 'a' } } },
  'an operator that does not exist': { filter: { title: { like: 'a%' } } },
  'a value of another type': { filter: { title: { eq: 5 } } },
  'a sort on a field that does not exist': { sort: [{ field: 'nothingLikeIt', direction: 'asc' }] },
  'a sort on the private field': { sort: [{ field: 'internalNotes', direction: 'asc' }] },
  'a sort on a field that cannot be sorted': { sort: [{ field: 'body', direction: 'asc' }] },
};

/** The published documents of the lists: three with a translation, two without. */
async function writeTheDocumentsOfTheLists(): Promise<void> {
  for (const [index, status] of ['ready', 'writing', 'idea', 'ready', 'writing'].entries()) {
    const letter = 'ABCDE'.charAt(index);
    const id = idOf(
      await rest.create({
        title: 'List ' + letter + (index === 1 ? ' 100%_\\' : ''),
        slug: 'list-' + letter.toLowerCase(),
        status,
        publishedOn: '2026-06-0' + String(index + 1),
        internalNotes: SECRET,
        ...(index % 2 === 0 ? { body: 'Body ' + letter } : {}),
      }),
    );
    let version = 1;
    if (index < 3) {
      await rest.update(
        id,
        1,
        { title: 'list ' + letter + ' in English', slug: 'list-en-' + letter.toLowerCase() },
        'en',
      );
      version = 2;
    }
    expect((await rest.publish(id, version)).code).toBe('OK');
  }
}

// --- The known differences ----------------------------------------------------
//
// Everything the two transports are meant to answer differently. A step or
// a query that is named here is compared with what the entry says, and one
// that is not named must be answered the same by both.

/**
 * 1. The status (ADR 0099, 0124). REST says the outcome in the status;
 * GraphQL answers 200 for an operation that ran, whatever it came to, and
 * 422 for one it refused before it ran. So VERSION_CONFLICT is 412 in REST
 * and 200 in GraphQL. A client of either decides by the code.
 */
const REST_STATUS: Record<string, number> = {
  OK: 200,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  UNIQUE_VIOLATION: 409,
  VERSION_CONFLICT: 412,
};
const REST_CREATED = 201;
/** No If-Match (ADR 0099). */
const REST_PRECONDITION_REQUIRED = 428;
const GRAPHQL_RAN = 200;
const GRAPHQL_REFUSED_BEFORE_IT_RAN = 422;

/**
 * 2. A read of one document that is not there (ADR 0121): NOT_FOUND in
 * REST, where a path names the document; in GraphQL the field is null and
 * there is no error, as for any nullable field. A write to a document that
 * is not there is NOT_FOUND in both.
 */
const READS_OF_NOTHING: readonly string[] = [
  'delivery: a draft is not there',
  'delivery: a document that does not exist',
  'delivery: an id that is no uuid',
  'delivery: after an unpublish it is not there',
  'read: a document that does not exist',
];

/**
 * 3. What the GraphQL schema has no word for (ADR 0119, 0124). The schema
 * is made from the definition, so a field, an operator or a sort key that
 * does not exist, and a value of another type, are refused by graphql-js
 * before the operation runs: 422, with the rule and no details. REST has
 * no schema in front of it, so the same request reaches the check of the
 * data layer and is answered with the path and the rule of the problem.
 * This is also the one place where the path in the details differs: REST
 * has one, GraphQL has none. Everywhere else the paths are the same words.
 *
 * 4. The version (ADR 0021, 0099, 0121). In REST it is the If-Match header:
 * without it 428, and the problem is at "headers.if-match". In GraphQL it
 * is a required argument, so an operation without it is no valid document.
 *
 * Each entry: the problem REST names, and the rule GraphQL names.
 */
interface RefusedByTheSchema {
  readonly rest: string;
  readonly graphql: 'operation' | 'document';
}
const STEPS_THE_SCHEMA_REFUSES: Record<string, RefusedByTheSchema> = {
  'create: a field that does not exist': {
    rest: 'nothingLikeIt: unknownField',
    graphql: 'operation',
  },
  'create: a system field': { rest: '_version: unknownField', graphql: 'operation' },
  'update: no version': { rest: 'headers.if-match: required', graphql: 'document' },
  'publish: no version': { rest: 'headers.if-match: required', graphql: 'document' },
};
const QUERIES_THE_SCHEMA_REFUSES: Record<string, RefusedByTheSchema> = {
  'a filter on a field that does not exist': {
    rest: 'filter.nothingLikeIt: unknownField',
    graphql: 'operation',
  },
  'an operator the type does not have': {
    rest: 'filter.title.gt: unknownOperator',
    graphql: 'operation',
  },
  'an operator that does not exist': {
    rest: 'filter.title.like: unknownOperator',
    graphql: 'operation',
  },
  'a value of another type': { rest: 'filter.title.eq: type', graphql: 'operation' },
  'a sort on a field that does not exist': {
    rest: 'sort[0].field: unknownField',
    graphql: 'operation',
  },
  'a sort on a field that cannot be sorted': {
    rest: 'sort[0].field: notSortable',
    graphql: 'operation',
  },
};
/**
 * The private field is a field of the admin API and no field of the
 * delivery API (ADR 0074): there both transports refuse it exactly as they
 * refuse a field that does not exist.
 */
const QUERIES_THE_DELIVERY_SCHEMA_REFUSES: Record<string, RefusedByTheSchema> = {
  'a filter on the private field': {
    rest: 'filter.internalNotes: unknownField',
    graphql: 'operation',
  },
  'a sort on the private field': { rest: 'sort[0].field: unknownField', graphql: 'operation' },
};

/**
 * 5. The limit "rows" (ADR 0127) is of GraphQL only: one operation may ask
 * for several lists, a REST request asks for one. Tested below.
 */
const ROWS_OF_AN_OPERATION = 200;

// --- The comparison -----------------------------------------------------------

type Compared = Omit<Outcome, 'status'>;

function withoutStatus(outcome: Outcome): Compared {
  const compared: { -readonly [Key in keyof Outcome]?: Outcome[Key] } = { ...outcome };
  delete compared.status;
  return compared as Compared;
}

function problemsOf(outcome: Outcome): string[] {
  const { problems = [] } = (outcome.details ?? {}) as {
    problems?: { path?: string; field?: string; rule: string }[];
  };
  return problems.map(({ path, field, rule }) => (path ?? field ?? '') + ': ' + rule);
}

/**
 * What GraphQL must answer where REST answered this, and the two statuses.
 * It also holds REST to what a known difference says of it.
 */
function expected(
  name: string,
  viaRest: Outcome,
  refused: Record<string, RefusedByTheSchema>,
  reads: readonly string[],
): { graphql: Compared; statuses: [number, number] } {
  const entry = refused[name];
  if (entry !== undefined) {
    expect(viaRest.code, name).toBe('VALIDATION_FAILED');
    expect(problemsOf(viaRest), name).toEqual([entry.rest]);
    return {
      graphql: { code: 'VALIDATION_FAILED', rule: entry.graphql },
      statuses: [
        entry.rest.startsWith('headers.if-match') ? REST_PRECONDITION_REQUIRED : 400,
        GRAPHQL_REFUSED_BEFORE_IT_RAN,
      ],
    };
  }
  if (reads.includes(name)) {
    expect(withoutStatus(viaRest), name).toEqual({
      code: 'NOT_FOUND',
      details: { collection: 'articles' },
    });
    return { graphql: { code: 'OK', document: null }, statuses: [404, GRAPHQL_RAN] };
  }
  const created = viaRest.code === 'OK' && name.startsWith('create');
  return {
    graphql: withoutStatus(viaRest),
    statuses: [created ? REST_CREATED : (REST_STATUS[viaRest.code] ?? 0), GRAPHQL_RAN],
  };
}

/** The ids, the times and the tag of a trace, replaced by what they are. */
function comparable(trace: Trace, tag: string): Trace {
  const ids: string[] = [];
  for (const outcome of Object.values(trace)) {
    const id = outcome.document?.['id'];
    if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
  }
  let text = JSON.stringify(trace);
  ids.forEach((id, index) => {
    text = text.replaceAll(id, '<document ' + String(index + 1) + '>');
  });
  text = text
    .replaceAll(tag, '<transport>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<time>');
  return JSON.parse(text) as Trace;
}

const APIS: readonly Api[] = ['admin', 'delivery'];
/** As each transport answered, ids and all. */
const raw: { rest: Trace; graphql: Trace } = { rest: {}, graphql: {} };
const traces: { rest: Trace; graphql: Trace } = { rest: {}, graphql: {} };
const lists: Record<Api, Record<string, { rest: Outcome; graphql: Outcome }>> = {
  admin: {},
  delivery: {},
};

beforeAll(async () => {
  server = await startTestServer('skelatest_contract');
  raw.rest = await scenario(rest);
  raw.graphql = await scenario(viaGraphql);
  traces.rest = comparable(raw.rest, rest.tag);
  traces.graphql = comparable(raw.graphql, viaGraphql.tag);
  await writeTheDocumentsOfTheLists();
  for (const api of APIS) {
    for (const [name, query] of Object.entries(QUERIES)) {
      lists[api][name] = {
        rest: await rest.list(api, query),
        graphql: await viaGraphql.list(api, query),
      };
    }
  }
}, 120_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('one scenario through REST and through GraphQL', () => {
  test('every step comes to the same outcome, code, details and document, but for the known differences', () => {
    expect(Object.keys(traces.graphql)).toEqual(Object.keys(traces.rest));
    expect(Object.keys(traces.rest).length).toBeGreaterThanOrEqual(45);

    for (const [name, viaRest] of Object.entries(traces.rest)) {
      const viaGraphqlToo = traces.graphql[name];
      if (viaGraphqlToo === undefined) throw new Error('No such step through GraphQL: ' + name);
      const { graphql: outcome, statuses } = expected(
        name,
        viaRest,
        STEPS_THE_SCHEMA_REFUSES,
        READS_OF_NOTHING,
      );

      expect.soft(withoutStatus(viaGraphqlToo), name).toEqual(outcome);
      expect.soft([viaRest.status, viaGraphqlToo.status], name).toEqual(statuses);
    }
  });

  test('every known difference names a step of the scenario', () => {
    for (const name of [...READS_OF_NOTHING, ...Object.keys(STEPS_THE_SCHEMA_REFUSES)]) {
      expect(Object.keys(traces.rest), name).toContain(name);
    }
  });

  // Two transports that are wrong in the same way would agree. So what the
  // ADRs promise of the steps is held once, on what REST answered.
  test('and what both say is what the decisions say', () => {
    const of = (name: string): Outcome => {
      const outcome = traces.rest[name];
      if (outcome === undefined) throw new Error('No such step: ' + name);
      return outcome;
    };
    const codes = (prefix: string): Record<string, string> =>
      Object.fromEntries(
        Object.entries(traces.rest)
          .filter(([name]) => name.startsWith(prefix))
          .map(([name, outcome]) => [name, outcome.code]),
      );

    // ADR 0058: null deletes, a field left out stays; in a create null is no value.
    expect(of('update: null deletes, a field left out stays').document).toMatchObject({
      body: null,
      internalNotes: SECRET,
      status: 'writing',
      _version: 2,
    });
    expect(of('create: null is no value, as a field left out').document).toMatchObject({
      body: null,
      internalNotes: null,
      status: 'idea',
    });
    // ADR 0021: every write names the version it was based on.
    expect(of('update: a version that is no longer current')).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { currentVersion: 2 },
    });
    expect(of('update: a version from the future').code).toBe('VERSION_CONFLICT');
    // ADR 0085: a publish names the version, an unpublish does not, and neither is a save.
    expect(of('publish: a version that is no longer current')).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { currentVersion: 4 },
    });
    expect(of('publish').document).toMatchObject({ _version: 4, _status: 'published' });
    expect(of('update: after a publish the status is changed').document).toMatchObject({
      _version: 5,
      _status: 'changed',
    });
    expect(of('unpublish').document).toMatchObject({ _status: 'draft', _publishedAt: null });
    expect(of('unpublish: again').code).toBe('OK');
    // The delivery API gives what was published, not what was saved after it.
    expect(of('delivery: the document as it was published').document).toMatchObject({
      title: 'Prvi, izmijenjen <transport>',
    });
    expect(of('delivery: another locale, with fallback').document).toMatchObject({
      title: 'First <transport>',
      body: null,
    });
    expect(codes('create: a')).toEqual({
      'create: a title only, the rest by default': 'OK',
      'create: a slug that is taken': 'UNIQUE_VIOLATION',
      'create: a field that does not exist': 'VALIDATION_FAILED',
      'create: a system field': 'VALIDATION_FAILED',
      'create: a locale the project does not have': 'VALIDATION_FAILED',
    });
    expect(of('publish: a document that is not ready')).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { problems: [{ field: 'publishedOn', rule: 'required' }] },
    });
    expect(of('publish: a slug another published document holds').code).toBe('UNIQUE_VIOLATION');
    expect(of('publish: the slug is free now').code).toBe('OK');
    for (const name of [
      'update: a document that does not exist',
      'update: an id that is no uuid',
      'publish: a document that does not exist',
      'unpublish: a document that does not exist',
    ]) {
      expect(of(name).code, name).toBe('NOT_FOUND');
    }
  });

  test('a document written through one is read the same through the other', async () => {
    const ids = [...Object.values(raw.rest), ...Object.values(raw.graphql)]
      .map((outcome) => outcome.document?.['id'])
      .filter((id): id is string => typeof id === 'string');
    const queries: Query[] = [{}, { locale: 'en' }, { locale: 'en', fallback: true }];
    let found = 0;

    for (const id of new Set(ids)) {
      for (const api of APIS) {
        for (const query of queries) {
          const viaRest = await rest.read(api, id, query);
          const outcome =
            viaRest.code === 'NOT_FOUND' ? { code: 'OK', document: null } : withoutStatus(viaRest);
          if (viaRest.code === 'OK') found += 1;

          expect(withoutStatus(await viaGraphql.read(api, id, query)), api + ' ' + id).toEqual(
            outcome,
          );
        }
      }
    }
    // Eight documents in the working state, two of them published, three ways each.
    expect(found).toBe(8 * 3 + 2 * 3);
  });
});

describe('one list through REST and through GraphQL', () => {
  test.each(APIS)(
    '%s: every query gives the same documents, the same cursor or the same refusal, but for the known differences',
    (api) => {
      const refused =
        api === 'delivery'
          ? { ...QUERIES_THE_SCHEMA_REFUSES, ...QUERIES_THE_DELIVERY_SCHEMA_REFUSES }
          : QUERIES_THE_SCHEMA_REFUSES;
      for (const name of Object.keys(refused)) expect(Object.keys(QUERIES), name).toContain(name);

      for (const [name, answered] of Object.entries(lists[api])) {
        const { graphql: outcome, statuses } = expected(name, answered.rest, refused, []);

        expect.soft(withoutStatus(answered.graphql), name).toEqual(outcome);
        expect.soft([answered.rest.status, answered.graphql.status], name).toEqual(statuses);
      }
    },
  );

  test('the queries are not all empty or all refused: each kind of answer is there', () => {
    const count = (api: Api, name: string): number | undefined =>
      lists[api][name]?.rest.items?.length;
    const rule = (api: Api, name: string): string[] => {
      const outcome = lists[api][name]?.rest;
      return outcome === undefined ? [] : problemsOf(outcome);
    };

    // Thirteen in the working state (eight of the scenario, five of the lists), seven published.
    expect([count('admin', 'the default list'), count('delivery', 'the default list')]).toEqual([
      13, 7,
    ]);
    expect(count('delivery', 'status is')).toBe(2);
    expect(count('delivery', 'title contains, whatever the case')).toBe(5);
    expect(count('delivery', 'title contains the wildcards of LIKE as text')).toBe(1);
    expect(count('delivery', 'another locale, filtered by the translation')).toBe(3);
    expect(count('delivery', 'the deepest filter')).toBe(0);
    expect(lists.delivery['a page of two']?.rest.nextCursor).toEqual(expect.any(String));
    // The limits of checkQuery (ADR 0076, 0099), the same in both.
    expect(rule('delivery', 'a filter too deep')).toEqual(['filter.not.not.not.not.not: tooDeep']);
    expect(rule('delivery', 'too many conditions')).toEqual(['filter.or: tooManyConditions']);
    expect(rule('delivery', 'too many values')).toEqual(['filter.slug.in: tooManyValues']);
    expect(rule('delivery', 'a limit over the largest')).toEqual(['limit: limit']);
    expect(rule('delivery', 'four sort keys')).toEqual(['sort: tooManySortKeys']);
    expect(rule('delivery', 'a cursor that is none')).toEqual(['after: cursor']);
    // One reading of an instant (ADR 0162): refused by the check, never by the database.
    for (const api of APIS) {
      expect(lists[api]['a time in the year 0000']?.rest.code, api).toBe('VALIDATION_FAILED');
      expect(lists[api]['a time in the year 0000']?.graphql.code, api).toBe('VALIDATION_FAILED');
      expect(rule(api, 'a time in the year 0000'), api).toEqual(['filter._updatedAt.gt: format']);
    }
    expect([
      count('admin', 'a time in the year 1'),
      count('delivery', 'a time in the year 1'),
    ]).toEqual([13, 7]);
  });

  test.each(APIS)(
    '%s: a cursor belongs to the list, not to the transport that gave it',
    async (api) => {
      const query: Query = {
        sort: [
          { field: 'status', direction: 'asc' },
          { field: 'title', direction: 'desc' },
        ],
        limit: 2,
      };
      const whole = (await rest.list(api, { ...query, limit: 100 })).items ?? [];
      const pages: Document[] = [];
      let after: string | undefined;
      let turn = 0;

      do {
        const via = turn % 2 === 0 ? rest : viaGraphql;
        const page = await via.list(api, after === undefined ? query : { ...query, after });
        expect(page.code).toBe('OK');
        pages.push(...(page.items ?? []));
        after = page.nextCursor ?? undefined;
        turn += 1;
      } while (after !== undefined && turn < 20);

      expect(turn).toBeGreaterThan(3);
      expect(pages).toEqual(whole);
    },
  );
});

describe('the private field', () => {
  const answers = (api: Api): Outcome[] => [
    ...Object.entries(raw.rest)
      .filter(([name]) => name.startsWith('delivery') === (api === 'delivery'))
      .map(([, outcome]) => outcome),
    ...Object.entries(raw.graphql)
      .filter(([name]) => name.startsWith('delivery') === (api === 'delivery'))
      .map(([, outcome]) => outcome),
    ...Object.values(lists[api]).flatMap((answered) => [answered.rest, answered.graphql]),
  ];

  test('is in no answer of the delivery API, through either transport', () => {
    const documents = answers('delivery').flatMap((outcome) => [
      ...(outcome.items ?? []),
      ...(outcome.document === undefined || outcome.document === null ? [] : [outcome.document]),
    ]);

    expect(documents.length).toBeGreaterThan(100);
    for (const document of documents) expect(Object.keys(document)).not.toContain('internalNotes');
    expect(JSON.stringify(answers('delivery'))).not.toContain(SECRET);
    // The check is no empty one: the admin API does answer with it.
    expect(JSON.stringify(answers('admin'))).toContain(SECRET);
  });

  test('is refused in a filter and in a sort of the delivery API exactly as a field that does not exist, in both', () => {
    const naming = (text: string): string => text.replaceAll('internalNotes', 'nothingLikeIt');
    for (const [privateField, noField] of [
      ['a filter on the private field', 'a filter on a field that does not exist'],
      ['a sort on the private field', 'a sort on a field that does not exist'],
    ] as const) {
      for (const via of ['rest', 'graphql'] as const) {
        expect(naming(JSON.stringify(lists.delivery[privateField]?.[via])), via).toBe(
          JSON.stringify(lists.delivery[noField]?.[via]),
        );
      }
      // And the admin API, which has the field, takes it.
      expect(lists.admin[privateField]?.rest.code).toBe('OK');
    }
  });
});

describe('the limit of GraphQL that REST has no use for', () => {
  test('rows: three lists of a hundred in one operation are refused, three requests of a hundred are not', async () => {
    const answer = await server.call(GRAPHQL_PATH.delivery, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query:
          '{ a: articles(limit: 100) { items { id } } b: articles(limit: 100) { items { id } } c: articles(limit: 100) { items { id } } }',
      }),
    });

    expect(3 * 100).toBeGreaterThan(ROWS_OF_AN_OPERATION);
    expect(answer.status).toBe(GRAPHQL_REFUSED_BEFORE_IT_RAN);
    expect(answer.body.errors?.map((error) => error.extensions.rule)).toEqual(['rows']);
    for (let request = 0; request < 3; request += 1) {
      expect((await rest.list('delivery', { limit: 100 })).code).toBe('OK');
    }
  });
});
