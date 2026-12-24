import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { MAX_JSON_DEPTH, scanJsonText, type JsonTextRefusal } from './scan-json-text.ts';
import { CHANGED_NUMBERS, KEPT_NUMBERS } from './testing/number-cases.ts';

const nested = (levels: number, open = '[', close = ']'): string =>
  open.repeat(levels) + close.repeat(levels);

describe('the depth of a text (ADR 0178)', () => {
  test('the limit is 32, the bracket at the top being 1', () => {
    expect(MAX_JSON_DEPTH).toBe(32);
    expect(scanJsonText('1')).toBeUndefined();
    expect(scanJsonText(nested(32))).toBeUndefined();
    expect(scanJsonText(nested(33))).toBe('depth');
  });

  test('objects and lists count alike, and mixed', () => {
    const levels = (count: number): string =>
      Array.from({ length: count }, (_, index) => (index % 2 === 0 ? '{"a":' : '[')).join('') +
      '1' +
      Array.from({ length: count }, (_, index) => ((count - 1 - index) % 2 === 0 ? '}' : ']')).join(
        '',
      );

    expect(() => JSON.parse(levels(33)) as unknown).not.toThrow();
    expect(scanJsonText(levels(32))).toBeUndefined();
    expect(scanJsonText(levels(33))).toBe('depth');
  });

  test('what is beside is not deeper: a long list of lists of the depth 32', () => {
    const text = '[' + Array.from({ length: 500 }, () => nested(31)).join(',') + ']';
    expect(scanJsonText(text)).toBeUndefined();
  });

  test.each([5000, 30_000, 500_000])(
    '%d levels are refused, with no error of the stack',
    (levels) => {
      expect(scanJsonText(nested(levels))).toBe('depth');
      expect(scanJsonText(nested(levels, '{"a":', '}'))).toBe('depth');
    },
  );

  test('brackets that close before any opens do not take the count below zero', () => {
    expect(scanJsonText(']'.repeat(5000) + '['.repeat(5000))).toBe('depth');
    expect(scanJsonText('}'.repeat(5000) + '{'.repeat(33))).toBe('depth');
    // No JSON, and not deep: passed on, for the parser to refuse.
    expect(scanJsonText(']'.repeat(5000) + '['.repeat(32))).toBeUndefined();
    expect(scanJsonText(']'.repeat(5000))).toBeUndefined();
  });

  test('a limit of its own', () => {
    expect(scanJsonText('{"a":[1]}', 2)).toBeUndefined();
    expect(scanJsonText('{"a":[[1]]}', 2)).toBe('depth');
  });
});

describe('the numbers of a text (ADR 0175)', () => {
  test.each(KEPT_NUMBERS)('%s passes, alone and inside', (token) => {
    expect(scanJsonText(token)).toBeUndefined();
    expect(scanJsonText(`{"a":[1,${token}],"b":${token}}`)).toBeUndefined();
  });

  test.each(CHANGED_NUMBERS)('%s is refused, alone and inside', (token) => {
    expect(scanJsonText(token)).toBe('number');
    expect(scanJsonText(`{"a":[1,${token}]}`)).toBe('number');
    expect(scanJsonText(`{"a":{"b":${token}}}`)).toBe('number');
    expect(scanJsonText(`[ ${token}\n]`)).toBe('number');
  });

  test('whichever is first in the text is the answer', () => {
    expect(scanJsonText('[1e400,' + nested(40) + ']')).toBe('number');
    expect(scanJsonText('[' + nested(40) + ',1e400]')).toBe('depth');
  });

  test('a token that is no number of JSON is not judged: the parser refuses it', () => {
    for (const text of [
      '01',
      '1.',
      '--1',
      '1e',
      '-',
      '1.0000000000000001.5',
      '9007199254740993e',
      '00000000000000000001',
    ]) {
      expect(scanJsonText(text)).toBeUndefined();
      expect(() => JSON.parse(text) as unknown).toThrow(SyntaxError);
    }
  });
});

describe('inside a string nothing counts', () => {
  test.each([
    ['brackets', JSON.stringify('['.repeat(100) + '{'.repeat(100))],
    ['a number no double carries', '"1e400 9007199254740993"'],
    ['the same in a key', '{"1e400 [[[[": 1}'],
    ['a quote that a backslash took, then brackets', '"a\\"' + '['.repeat(100) + '"'],
    ['a quote that a backslash took, then a number', '"a\\" 1e400"'],
    ['two backslashes and a quote end the string', '["a\\\\",1]'],
    ['an escape of four digits', '"\\u0031e400 \\u005b\\u005b"'],
    ['a string of 33 strings', '[' + Array.from({ length: 33 }, () => '"["').join(',') + ']'],
  ])('%s', (_what, text) => {
    expect(() => JSON.parse(text) as unknown).not.toThrow();
    expect(scanJsonText(text)).toBeUndefined();
  });

  test.each([
    [
      'two backslashes and a quote end the string: the number after it is judged',
      '["a\\\\",1e400]',
      'number',
    ],
    ['three backslashes and a quote do not, and then one does', '["a\\\\\\"",1e400]', 'number'],
    [
      'after a string of brackets the depth is counted again',
      '["[[[[",' + nested(32) + ']',
      'depth',
    ],
    ['a key is a string, and its value is not', '{"1e400":1e400}', 'number'],
  ] as const)('%s', (_what, text, refusal: JsonTextRefusal) => {
    expect(() => JSON.parse(text) as unknown).not.toThrow();
    expect(scanJsonText(text)).toBe(refusal);
  });

  test('a string that never ends is passed on, for the parser to refuse', () => {
    for (const text of ['"abc', '"abc\\', '["a\\"]', '"']) {
      expect(scanJsonText(text)).toBeUndefined();
      expect(() => JSON.parse(text) as unknown).toThrow(SyntaxError);
    }
  });
});

// The reference: what the parser itself says a number of the text was
// written as. It is in this test alone (ADR 0178): a reviver is called
// recursively, and is slow.
type Reviver = (
  this: unknown,
  key: string,
  value: unknown,
  context?: { source?: string },
) => unknown;
function sourcesOfNumbers(text: string): string[] {
  const sources: string[] = [];
  const reviver: Reviver = (_key, value, context) => {
    if (typeof value === 'number') {
      if (context?.source === undefined)
        throw new Error('This runtime hands a reviver no source text.');
      sources.push(context.source);
    }
    return value;
  };
  JSON.parse(text, reviver);
  return sources;
}

/** The rule on one source text, the plain way: see number-token.test.ts for the same against BigInt. */
const keeps = (source: string): boolean => {
  const digitsOf = (text: string): string => {
    const [mantissa = '', exponent = '0'] = text.replace(/^-/, '').toLowerCase().split('e');
    const [whole = '', fraction = ''] = mantissa.split('.');
    const all = (whole + fraction).replace(/^0+/, '');
    const kept = all.replace(/0+$/, '');
    if (kept === '') return '0';
    return kept + 'e' + String(Number(exponent) - fraction.length + (all.length - kept.length));
  };
  const value = Number(source);
  return Number.isFinite(value) && digitsOf(source) === digitsOf(String(value));
};

const digits = (max: number) =>
  fc
    .array(fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'), {
      minLength: 1,
      maxLength: max,
    })
    .map((all) => all.join(''));
const numberText = fc.oneof(
  {
    weight: 3,
    arbitrary: fc
      .double({ noNaN: true, noDefaultInfinity: true })
      .map((value) => JSON.stringify(value)),
  },
  { weight: 2, arbitrary: fc.integer().map(String) },
  { weight: 1, arbitrary: fc.constantFrom(...KEPT_NUMBERS, ...CHANGED_NUMBERS) },
  {
    weight: 3,
    arbitrary: fc
      .tuple(
        fc.constantFrom('', '-'),
        digits(20),
        fc.option(digits(20), { nil: undefined }),
        fc.option(fc.integer({ min: -330, max: 330 }), { nil: undefined }),
      )
      .map(
        ([sign, whole, fraction, exponent]) =>
          sign +
          (whole.replace(/^0+/, '') || '0') +
          (fraction === undefined ? '' : '.' + fraction) +
          (exponent === undefined ? '' : 'e' + String(exponent)),
      ),
  },
);
const space = fc.constantFrom('', '', ' ', '\n', '\t ');
/** Strings with everything that could be taken for structure. */
const stringText = fc
  .oneof(
    fc.string(),
    fc.constantFrom('[', ']', '{', '}', '"', '\\', '\\"', '1e400', '[[[[', '\\\\', ',', ':'),
    fc
      .array(fc.constantFrom('[', '"', '\\', '1', 'e', '4', '0', '{'), { maxLength: 12 })
      .map((all) => all.join('')),
  )
  .map((text) => JSON.stringify(text));

/** A valid JSON text, written out piece by piece so that its numbers are any number of JSON. */
const jsonText: fc.Arbitrary<string> = fc.letrec<{ value: string }>((tie) => ({
  value: fc.oneof(
    { maxDepth: 6 },
    numberText,
    stringText,
    fc.constantFrom('true', 'false', 'null'),
    fc
      .array(fc.tuple(space, tie('value'), space), { maxLength: 4 })
      .map((items) => '[' + items.map((item) => item.join('')).join(',') + ']'),
    fc
      .uniqueArray(fc.tuple(space, stringText, space, tie('value')), {
        maxLength: 4,
        // One key once: of two members with one key the parser keeps the last and hands a reviver that one alone.
        selector: (member) => member[1],
      })
      .map(
        (members) =>
          '{' +
          members
            .map(([before, key, after, value]) => before + key + after + ':' + value)
            .join(',') +
          '}',
      ),
  ),
})).value;

describe('a number the scan does not look at twice is one the rule keeps', () => {
  // The scan passes a short number on without judging it in full. Every
  // number of that kind, at the ends of what "short" means, is one the
  // rule itself keeps.
  test('at most 15 digits, at most 20 in all, and an exponent up to 280 either way', () => {
    const digit = fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9');
    const short = fc
      .record({
        sign: fc.constantFrom('', '-'),
        zeros: fc.integer({ min: 0, max: 5 }),
        digits: fc.array(digit, { minLength: 1, maxLength: 15 }).map((all) => all.join('')),
        point: fc.integer({ min: 0, max: 15 }),
        exponent: fc.option(
          fc.tuple(
            fc.constantFrom('e', 'E'),
            fc.constantFrom('', '+', '-'),
            fc.oneof(fc.integer({ min: 0, max: 280 }), fc.constantFrom(279, 280)),
          ),
          { nil: undefined },
        ),
      })
      .map(({ sign, zeros, digits: all, point, exponent }) => {
        // Zeros in front of the fraction: 0.00012; or a point inside the digits: 12.345.
        const at = Math.min(point, all.length);
        const whole = zeros > 0 ? '0' : all.slice(0, at).replace(/^0+(?=.)/, '') || '0';
        const fraction = zeros > 0 ? '0'.repeat(zeros - 1) + all : all.slice(at);
        return (
          sign +
          whole +
          (fraction === '' ? '' : '.' + fraction) +
          (exponent === undefined ? '' : exponent[0] + exponent[1] + String(exponent[2]))
        );
      });
    fc.assert(
      fc.property(short, (token) => {
        expect(() => JSON.parse(token) as unknown).not.toThrow();
        expect(keeps(token)).toBe(true);
        expect(scanJsonText(token)).toBeUndefined();
      }),
      { numRuns: 10_000 },
    );
  });

  test.each([
    '1e281',
    '1e-281',
    '1e0281',
    '1234567890123456',
    '0.1234567890123456',
    '0.00000000000000000001',
    '1e308',
    '1e309',
    '2e-324',
    '5e-324',
  ])('past those ends a number is judged in full: %s', (token) => {
    expect(scanJsonText(token)).toBe(keeps(token) ? undefined : 'number');
  });
});

describe('the scan against what the parser itself read', () => {
  test('this runtime hands a reviver the source text of a number', () => {
    expect(sourcesOfNumbers('[1.0000000000000001, {"a": 1e2}]')).toEqual([
      '1.0000000000000001',
      '1e2',
    ]);
  });

  test('for any valid JSON, the scan refuses a number exactly when the parser read one that is not kept', () => {
    fc.assert(
      fc.property(jsonText, (text) => {
        const expected = sourcesOfNumbers(text).every(keeps) ? undefined : 'number';
        expect(scanJsonText(text)).toBe(expected);
      }),
      { numRuns: 10_000 },
    );
  });

  test('a number under a key that a later member replaces is judged all the same', () => {
    // The parser keeps the last of two members with one key, so nothing of
    // the first is stored. The scan reads the text, not the value: it
    // refuses the number, which is the stricter of the two answers.
    const text = '{"a":9007199254740993,"a":0}';

    expect(sourcesOfNumbers(text)).toEqual(['0']);
    expect(scanJsonText(text)).toBe('number');
  });

  test('for any valid JSON, the scan refuses the depth exactly when the value is deeper than the limit', () => {
    const depthOf = (value: unknown): number =>
      typeof value !== 'object' || value === null
        ? 0
        : 1 + Math.max(0, ...Object.values(value).map(depthOf));
    fc.assert(
      fc.property(
        fc.jsonValue({ maxDepth: 6 }),
        fc.integer({ min: 1, max: 6 }),
        fc.constantFrom(0, 2),
        (value, limit, indent) => {
          const text = JSON.stringify(value, null, indent);
          expect(scanJsonText(text, limit)).toBe(depthOf(value) > limit ? 'depth' : undefined);
        },
      ),
      { numRuns: 2000 },
    );
  });
});
