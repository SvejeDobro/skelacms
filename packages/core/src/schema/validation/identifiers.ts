/** The characters of a generated id: lowercase, without `l`, `1`, `o` and `0`. */
const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const ID_LENGTH = 8;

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
 * letter, with letters and digits only.
 *
 * This is stricter than the reserved-name rules alone (no leading `_`, no
 * `__`). One shape for names means one way to derive table and column names
 * and one set of names that is valid in SQL, GraphQL and JavaScript alike.
 */
export function isValidName(name: string): boolean {
  return /^[a-z][a-zA-Z0-9]*$/.test(name);
}

export const NAME_SHAPE =
  'a name starts with a lowercase letter and contains only letters and digits, for example "publishedOn"';

/** Field names the system keeps for itself. */
export const RESERVED_FIELD_NAMES: readonly string[] = ['id'];

/** Whether a string is a real calendar date written as `YYYY-MM-DD`. */
export function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}
