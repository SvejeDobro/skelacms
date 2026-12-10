import { randomInt } from 'node:crypto';

import { ID_ALPHABET, ID_LENGTH, type IdPrefix } from './validation/identifiers.ts';

/**
 * Makes a new id of the shape of ADR 0022: the prefix and 8 random
 * characters from the id alphabet.
 *
 * An id is never reused (ADR 0022, 0044), so the caller says which ids are
 * taken: every id in the schema lockfile, retired ones included, and every
 * id in the definitions. A candidate that is taken is thrown away and
 * another one is drawn.
 */
export function generateId(prefix: IdPrefix, isTaken: (id: string) => boolean): string {
  let id: string;
  do {
    let characters = '';
    for (let index = 0; index < ID_LENGTH; index += 1) {
      characters += ID_ALPHABET.charAt(randomInt(ID_ALPHABET.length));
    }
    id = `${prefix}_${characters}`;
  } while (isTaken(id));
  return id;
}
