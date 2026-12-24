import { GraphQLError, Kind, parseValue } from 'graphql';
import { describe, expect, test } from 'vitest';

import { JSON_LITERAL_FAULTS, jsonLiteralFaultOf, jsonScalar } from './json.ts';

// The scalar JSON alone (plan repository, ADR 0176): what a literal of a
// document is read as, and what it is refused for. Through the server the
// same is held in json.integration.test.ts of the server.

/** A value that must be in no refusal. */
const MARK = 'MARK-2b7e';

const read = (literal: string): unknown => jsonScalar.parseLiteral(parseValue(literal), {});
function refusal(literal: string): GraphQLError {
  try {
    read(literal);
  } catch (error) {
    if (error instanceof GraphQLError) return error;
    throw error;
  }
  throw new Error(`Expected a refusal of ${literal}.`);
}
const faultOf = (literal: string): unknown => jsonLiteralFaultOf(refusal(literal));
const lists = (depth: number, bottom = '1'): string =>
  '['.repeat(depth) + bottom + ']'.repeat(depth);
const objects = (depth: number, bottom = '1'): string =>
  '{ a: '.repeat(depth) + bottom + ' }'.repeat(depth);

describe('a literal that is read', () => {
  test('an object, a list, and everything of JSON inside', () => {
    expect(read('{ a: [1, -2.5, "text", true, false, null, {}, []], b: { c: "Čaj" } }')).toEqual({
      a: [1, -2.5, 'text', true, false, null, {}, []],
      b: { c: 'Čaj' },
    });
    expect(read('[]')).toEqual([]);
    expect(read('{}')).toEqual({});
  });

  test('null is null, which clears the field', () => {
    expect(read('null')).toBeNull();
  });

  test('a top that is no object and no list is handed on as it is: the data layer answers for it', () => {
    expect(read('"text"')).toBe('text');
    expect(read('5')).toBe(5);
    expect(read('2.5')).toBe(2.5);
    expect(read('true')).toBe(true);
  });

  test('a number is the number of its token', () => {
    expect(read('[0, -0, 1e2, 0.1, 0.10, 9007199254740991, 1.5e-7]')).toEqual([
      0, -0, 100, 0.1, 0.1, 9007199254740991, 1.5e-7,
    ]);
  });

  test('a block string and an escape are the text they stand for', () => {
    expect(read('{ a: """two\nlines""", b: "tab\\t" }')).toEqual({ a: 'two\nlines', b: 'tab\t' });
  });

  test('the value has the prototype of an object and nothing set on it', () => {
    const value = read('{ a: { toString: 1, hasOwnProperty: 2, valueOf: 3 } }') as {
      a: Record<string, unknown>;
    };
    expect(Object.getPrototypeOf(value.a)).toBe(Object.prototype);
    expect(Object.keys(value.a)).toEqual(['toString', 'hasOwnProperty', 'valueOf']);
  });

  test('a depth of 10 is read, of lists and of objects', () => {
    expect(read(lists(10))).toEqual(JSON.parse(lists(10)));
    expect(JSON.stringify(read(objects(10)))).toBe(`${'{"a":'.repeat(10)}1${'}'.repeat(10)}`);
  });

  test('a variable as the whole value never reaches the scalar as a literal: GraphQL hands it its value', () => {
    expect(jsonScalar.parseValue({ a: 1 })).toEqual({ a: 1 });
    const value = [1, { a: null }];
    // As it is: no copy, and nothing judged here.
    expect(jsonScalar.parseValue(value)).toBe(value);
    expect(jsonScalar.serialize(value)).toBe(value);
  });
});

describe('a literal that is refused', () => {
  test.each([
    ['a variable in an object', '{ a: $x }', 'variable'],
    ['a variable in a list', '[1, $x]', 'variable'],
    ['a variable deep inside', '{ a: [{ b: [$x] }] }', 'variable'],
    ['a bare word', '{ a: yes }', 'word'],
    ['a bare word in a list', '[RED]', 'word'],
    ['a bare word at the top', 'RED', 'word'],
    ['the key __proto__', '{ __proto__: { admin: true } }', 'forbiddenKey'],
    ['the key constructor, deep', '{ a: [{ constructor: 1 }] }', 'forbiddenKey'],
    ['the key prototype, deep', '[[{ a: { prototype: 1 } }]]', 'forbiddenKey'],
    ['a depth of 11 of lists', lists(11), 'depth'],
    ['a depth of 11 of objects', objects(11), 'depth'],
    ['an empty list at the depth 11', lists(10, '[]'), 'depth'],
    ['an empty object at the depth 11', objects(10, '{}'), 'depth'],
    ['a number with more digits than a number carries', '[0.30000000000000001]', 'number'],
    ['a whole number past the safe range, written out', '{ n: 9007199254740993 }', 'number'],
    ['a number too large for one', '[1e400]', 'number'],
    ['a number that is nearly one', '{ n: 1.0000000000000001 }', 'number'],
  ])('%s', (_what, literal, fault) => {
    expect(faultOf(literal)).toBe(fault);
  });

  test('the order is that of reading: what stands first in the document is what is said', () => {
    expect(faultOf('{ a: $x, prototype: 1 }')).toBe('variable');
    expect(faultOf('{ prototype: $x }')).toBe('forbiddenKey');
    expect(faultOf('[1e400, $x]')).toBe('number');
  });

  test('a key is refused before its value is read', () => {
    // The value under the key is 100 levels deep: it is never entered.
    expect(faultOf(`{ constructor: ${lists(100)} }`)).toBe('forbiddenKey');
  });

  test('a container past the limit is refused before it is entered: the depth of the stack is at most the limit', () => {
    // The parser of GraphQL calls itself for each level, so the depth here is one it still reads.
    expect(faultOf(lists(500))).toBe('depth');
    expect(faultOf(objects(500))).toBe('depth');
  });

  test('a refusal repeats nothing of the literal: its words are fixed (ADR 0167)', () => {
    const words = new Set<string>();
    for (const literal of [
      `{ ${MARK.replace('-', '_')}: $x, b: "${MARK}" }`,
      `{ a: ${MARK.replace('-', '_')} }`,
      `{ a: "${MARK}", prototype: "${MARK}" }`,
      lists(11, `"${MARK}"`),
      `{ a: "${MARK}", n: 73407341.00000000000000001 }`,
    ]) {
      const error = refusal(literal);
      const whole = JSON.stringify([error.message, error.extensions]);
      expect(whole).not.toContain(MARK);
      expect(whole).not.toContain(MARK.replace('-', '_'));
      expect(whole).not.toContain('73407341');
      words.add(error.message);
    }
    expect([...words].sort()).toEqual(
      Object.values(JSON_LITERAL_FAULTS)
        .map((reason) => `A value written in the document is no JSON value: ${reason}.`)
        .sort(),
    );
  });

  test('an error of another origin is no refusal of the scalar, whatever its extensions say', () => {
    expect(jsonLiteralFaultOf(new GraphQLError('other'))).toBeUndefined();
    for (const fault of ['constructor', 'toString', '__proto__', 5, null, {}]) {
      expect(
        jsonLiteralFaultOf(
          new GraphQLError('other', { extensions: { skelacmsJsonLiteralFault: fault } }),
        ),
      ).toBeUndefined();
    }
  });

  test('the refusal points at the literal', () => {
    const node = parseValue('{ a: $x }');
    try {
      jsonScalar.parseLiteral(node, {});
    } catch (error) {
      expect((error as GraphQLError).nodes?.[0]?.kind).toBe(Kind.OBJECT);
      return;
    }
    throw new Error('Expected a refusal.');
  });
});
