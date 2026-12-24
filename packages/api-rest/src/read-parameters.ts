import { quoteList } from '@skelacms/core/internal';
import { MAX_JSON_DEPTH, scanJsonText } from '@skelacms/json-text';
import { parse } from 'secure-json-parse';

// The parameters of a read (plan repository, ADR 0099): from the URL of a
// GET, or from the body of a search. A translation and nothing else: what
// comes out goes to the data layer, which checks every part of it. The
// only rules here are those of the HTTP layer: a parameter is known, is
// given once, and a filter is JSON of a bounded length.

/**
 * Makes the error for a request the HTTP layer refuses. The server hands
 * it over when it mounts the routes (ADR 0110): this package decides
 * nothing about what a client sees.
 */
export type Refuse = (status: 400 | 428, path: string, rule: string, message: string) => Error;

/** A filter in a URL, in characters (ADR 0099). Checked before it is parsed. */
export const MAX_FILTER_LENGTH = 4096;
/** A sort in a URL, in characters: far more than five field names take. */
export const MAX_SORT_LENGTH = 1000;

export const LIST_PARAMETERS = ['locale', 'fallback', 'filter', 'sort', 'limit', 'after'] as const;
export const DOCUMENT_PARAMETERS = ['locale', 'fallback'] as const;
export const WRITE_PARAMETERS = ['locale'] as const;

/** Which parameters a request takes: those of a list, of one document, or of a write. */
export type ParametersOf = 'list' | 'document' | 'write';
const PARAMETERS: Readonly<Record<ParametersOf, readonly string[]>> = {
  list: LIST_PARAMETERS,
  document: DOCUMENT_PARAMETERS,
  write: WRITE_PARAMETERS,
};

/** What a request asked to read. Nothing in it is trusted. */
export interface ReadRequest {
  /** The locale as it was sent. It only selects one of the project's locales (ADR 0077). */
  readonly locale: unknown;
  /** The query for the data layer: `{ filter?, sort?, limit?, after?, fallback? }`. */
  readonly query: Readonly<Record<string, unknown>>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/**
 * Every parameter is one of the list and is given once. The name of a
 * parameter that is not known is not repeated: the client wrote it.
 */
function knownOnce(
  source: 'query' | 'body',
  input: Record<string, unknown>,
  allowed: readonly string[],
  refuse: Refuse,
): void {
  for (const [name, value] of Object.entries(input)) {
    if (!allowed.includes(name)) {
      throw refuse(
        400,
        source,
        'unknown',
        `This read takes ${quoteList(allowed)} and nothing else. Nothing is ignored.`,
      );
    }
    if (source === 'query' && typeof value !== 'string') {
      throw refuse(400, `query.${name}`, 'repeated', 'A parameter is given once.');
    }
  }
}

/** `-publishedOn,title` as the list the data layer takes. What a name is, it decides. */
function sortOf(text: string, refuse: Refuse): unknown {
  if (text.length > MAX_SORT_LENGTH) {
    throw refuse(
      400,
      'query.sort',
      'size',
      `A sort is at most ${String(MAX_SORT_LENGTH)} characters.`,
    );
  }
  return text
    .split(',')
    .map((part) =>
      part.startsWith('-')
        ? { field: part.slice(1), direction: 'desc' }
        : { field: part, direction: 'asc' },
    );
}

const SCAN_REFUSALS = {
  depth: `A filter nests at most ${String(MAX_JSON_DEPTH)} levels deep.`,
  number:
    'A number in the filter has more digits than a number can carry, or is too large for one. Write it with fewer digits.',
} as const;

/**
 * The filter of a URL. Its length is checked before anything reads it. Its
 * text is scanned as that of a body is (ADR 0178), so that a GET and a
 * search refuse the same, and it is parsed by the parser of a body, which
 * refuses `__proto__` and `constructor`. Nothing of it is repeated in a
 * refusal.
 */
function filterOf(text: string, refuse: Refuse): unknown {
  if (text.length > MAX_FILTER_LENGTH) {
    throw refuse(
      400,
      'query.filter',
      'size',
      `A filter in a URL is at most ${String(MAX_FILTER_LENGTH)} characters. A longer one goes in the body of a search.`,
    );
  }
  const refused = scanJsonText(text);
  if (refused !== undefined) throw refuse(400, 'query.filter', refused, SCAN_REFUSALS[refused]);
  try {
    return parse(text, undefined, { protoAction: 'error', constructorAction: 'error' }) as unknown;
  } catch {
    // JSON the library refused was refused for a key, and the answer says so (ADR 0179).
    if (isJson(text)) {
      throw refuse(
        400,
        'query.filter',
        'forbiddenKey',
        'The filter holds a key that is never accepted.',
      );
    }
    throw refuse(
      400,
      'query.filter',
      'json',
      'The filter is JSON, for example {"title":{"eq":"…"}}.',
    );
  }
}

/**
 * Whether a text the safe parser refused is JSON all the same. The text
 * passed the scan, so it nests at most 32 deep; the value is not kept.
 */
function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const WHOLE_NUMBER = /^[1-9]\d{0,8}$/;

/**
 * The parameters of a GET.
 *
 * @param query the query string as the framework parsed it: a string for a parameter, a list for one given twice
 * @param of which parameters the request takes: a list all six, one document `locale` and `fallback`, a write `locale`
 * @throws what `refuse` makes, for a parameter that is unknown or repeated, and for a filter that is too long or no JSON
 */
export function readFromUrl(
  query: unknown,
  refuse: Refuse,
  of: ParametersOf = 'list',
): ReadRequest {
  // The parser of the framework returns an object with a prototype of its
  // own, so this asks only for an object. Anything else is a mistake of the
  // program: reading it as "no parameters" would ignore what was sent.
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    throw new TypeError('The query string of a request is an object of its parameters.');
  }
  const input: Record<string, unknown> = Object.fromEntries(Object.entries(query));
  knownOnce('query', input, PARAMETERS[of], refuse);
  const { locale, fallback, filter, sort, limit, after } = input;

  if (fallback !== undefined && fallback !== 'true') {
    throw refuse(400, 'query.fallback', 'value', '"fallback" is true, or it is left out.');
  }
  return {
    locale,
    query: {
      ...(fallback === undefined ? {} : { fallback: true }),
      ...(typeof filter === 'string' ? { filter: filterOf(filter, refuse) } : {}),
      ...(typeof sort === 'string' ? { sort: sortOf(sort, refuse) } : {}),
      // A number when it is written as one; anything else is for the data layer to refuse.
      ...(typeof limit === 'string'
        ? { limit: WHOLE_NUMBER.test(limit) ? Number(limit) : limit }
        : {}),
      ...(typeof after === 'string' ? { after } : {}),
    },
  };
}

/**
 * The parameters of a search: the same members with the same meaning, in a
 * JSON body, `filter` and `sort` as the values the data layer takes.
 *
 * @throws what `refuse` makes, for a body that is no object or has a member that is not known
 */
export function readFromBody(body: unknown, refuse: Refuse): ReadRequest {
  if (!isPlainObject(body)) {
    throw refuse(400, 'body', 'notAnObject', 'The body of a search is a JSON object.');
  }
  knownOnce('body', body, LIST_PARAMETERS, refuse);
  const { locale, ...query } = body;
  return { locale, query };
}

/** One strong tag made of a version and nothing else: `"12"`. */
const VERSION_TAG = /^"([1-9]\d{0,9})"$/;

/**
 * The version a save or a publish was based on, from `If-Match` (ADR
 * 0099). Exactly one strong tag: `*`, a list of tags and a weak tag would
 * each mean "whatever is there", which is what the version exists to
 * prevent.
 *
 * @throws what `refuse` makes: 428 without the header, 400 for a header that is not one such tag
 */
export function versionOf(header: string | string[] | undefined, refuse: Refuse): number {
  if (header === undefined) {
    throw refuse(
      428,
      'headers.if-match',
      'required',
      'This request names the version it was based on: If-Match with the ETag of the document as it was read.',
    );
  }
  const match = typeof header === 'string' ? VERSION_TAG.exec(header) : null;
  if (match === null) {
    throw refuse(
      400,
      'headers.if-match',
      'format',
      'If-Match is exactly one tag as an ETag of a document gave it, for example "3". No "*", no list and no weak tag.',
    );
  }
  return Number(match[1]);
}
