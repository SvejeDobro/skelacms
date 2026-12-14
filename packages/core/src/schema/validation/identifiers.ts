/** The characters of a generated id: lowercase, without `l`, `1`, `o` and `0`. */
export const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export const ID_LENGTH = 8;

export type IdPrefix = 'col' | 'fld';

/** Whether an id has the exact shape of ADR 0022: a prefix and 8 characters. */
export function isValidId(id: string, prefix: IdPrefix): boolean {
  return new RegExp(`^${prefix}_[${ID_ALPHABET}]{${ID_LENGTH}}$`).test(id);
}

export function describeIdShape(prefix: IdPrefix): string {
  return `"${prefix}_" followed by ${ID_LENGTH} characters from "${ID_ALPHABET}"`;
}

/**
 * Names of collections and fields: camelCase, starting with a lowercase
 * letter, with letters and digits only, and never two uppercase letters in a
 * row ("userId", not "userID").
 *
 * This is stricter than the reserved-name rules alone (no leading `_`, no
 * `__`). One shape for names means one way to derive table and column names
 * and one set of names that is valid in SQL, GraphQL and JavaScript alike.
 *
 * Two uppercase letters in a row are refused because of what they turn into.
 * A converter that reads "ID" as one word gives "userId" and "userID" the
 * same column, "user_id"; ours would give "user_i_d". Neither is wanted.
 */
export function isValidName(name: string): boolean {
  return /^[a-z][a-zA-Z0-9]*$/.test(name) && !/[A-Z]{2}/.test(name);
}

export const NAME_SHAPE =
  'a name starts with a lowercase letter, contains only letters and digits, ' +
  'and never has two uppercase letters in a row, for example "publishedOn" or "htmlUrl"';

/**
 * The snake_case form of a valid name, used for tables and columns:
 * "publishedOn" becomes "published_on". For valid names the conversion can
 * be reversed, so two names never share one derived name.
 */
export function toSnakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * Names that every JavaScript object already has, or that change how an
 * object behaves. Documents and definitions are objects keyed by these
 * names, so a field called "constructor" invites bugs and prototype
 * pollution. A test checks this list against `Object.prototype`.
 */
const UNSAFE_IN_JAVASCRIPT: readonly string[] = [
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'prototype',
  'toLocaleString',
  'toString',
  'valueOf',
];

/** The words of a filter that are not field names (plan repository, ADR 0075). */
export const FILTER_WORDS: readonly string[] = ['and', 'not', 'or'];

/** Field names the system keeps for itself. */
export const RESERVED_FIELD_NAMES: readonly string[] = [
  'id',
  ...FILTER_WORDS,
  ...UNSAFE_IN_JAVASCRIPT,
];

/**
 * Collection names the system keeps for itself. Collections become GraphQL
 * types, REST routes and tables, so the GraphQL root names and the names the
 * API and the admin use for themselves are taken.
 */
export const RESERVED_COLLECTION_NAMES: readonly string[] = [
  'admin',
  'api',
  'auth',
  // The route of the admin API that describes the collections (ADR 0128).
  'collections',
  'files',
  'graphql',
  'media',
  'mutation',
  'query',
  'subscription',
  ...UNSAFE_IN_JAVASCRIPT,
];

/** Whether a string is a real calendar date written as `YYYY-MM-DD`. */
export function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}
