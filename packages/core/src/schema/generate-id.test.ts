import { describe, expect, test } from 'vitest';

import { generateId } from './generate-id.ts';
import { isValidId } from './validation/identifiers.ts';

describe('generateId', () => {
  test('an id has the prefix and the exact shape the validator accepts', () => {
    for (let run = 0; run < 200; run += 1) {
      expect(
        isValidId(
          generateId('col', () => false),
          'col',
        ),
      ).toBe(true);
      expect(
        isValidId(
          generateId('fld', () => false),
          'fld',
        ),
      ).toBe(true);
    }
  });

  test('a candidate that is taken is never returned', () => {
    const refused: string[] = [];
    const id = generateId('fld', (candidate) => {
      if (refused.length < 3) {
        refused.push(candidate);
        return true;
      }
      return false;
    });

    expect(refused).toHaveLength(3);
    expect(refused).not.toContain(id);
  });

  test('two ids in a row differ', () => {
    expect(generateId('fld', () => false)).not.toBe(generateId('fld', () => false));
  });
});
