import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { isJsonNumber, isReadBackAsWritten } from './number-token.ts';
import { CHANGED_NUMBERS, KEPT_NUMBERS } from './testing/number-cases.ts';

/**
 * The rule written the plain way, for a short token: both texts as an
 * integer of BigInt and a power of ten, with no limit of digits. What the
 * function under test must agree with, and may not be written like.
 */
function plainly(token: string): boolean {
  const canonical = (text: string): string => {
    const found = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
    if (found === null) throw new Error('Not a number.');
    const fraction = found[3] ?? '';
    let digits = BigInt((found[2] ?? '') + fraction);
    let power = BigInt(found[4] ?? '0') - BigInt(fraction.length);
    if (digits === 0n) return '0';
    while (digits % 10n === 0n) {
      digits /= 10n;
      power += 1n;
    }
    return `${String(digits)}e${String(power)}`;
  };
  const value = Number(token);
  return Number.isFinite(value) && canonical(token) === canonical(String(value));
}

const digits = (max: number) =>
  fc
    .array(fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'), {
      minLength: 1,
      maxLength: max,
    })
    .map((all) => all.join(''));

/** A number as JSON writes one, of every form: short and long, with and without a fraction and an exponent. */
const numberToken = fc
  .record({
    sign: fc.constantFrom('', '-'),
    whole: digits(22).map((text) => text.replace(/^0+/, '') || '0'),
    fraction: fc.option(digits(22), { nil: undefined }),
    exponent: fc.option(
      fc.tuple(
        fc.constantFrom('e', 'E'),
        fc.constantFrom('', '+', '-'),
        fc.oneof(digits(3), fc.constantFrom('0', '00308', '308', '309', '323', '324', '325')),
      ),
      { nil: undefined },
    ),
  })
  .map(
    ({ sign, whole, fraction, exponent }) =>
      sign +
      whole +
      (fraction === undefined ? '' : '.' + fraction) +
      (exponent === undefined ? '' : exponent.join('')),
  );

describe('a number that is read back as it was written (ADR 0175)', () => {
  test.each(KEPT_NUMBERS)('%s is', (token) => {
    expect(isReadBackAsWritten(token)).toBe(true);
    expect(plainly(token)).toBe(true);
  });

  test.each(CHANGED_NUMBERS)('%s is not: a double carries another number', (token) => {
    expect(isReadBackAsWritten(token)).toBe(false);
    expect(plainly(token)).toBe(false);
  });

  test('the reason is the digits, never the form: the same number written six ways', () => {
    for (const token of ['100', '100.0', '1e2', '1E+02', '0.01e4', '10000e-2']) {
      expect(isReadBackAsWritten(token)).toBe(true);
    }
  });

  test('every number JavaScript writes is read back as written', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (value) => {
        expect(isReadBackAsWritten(String(value))).toBe(true);
      }),
      { numRuns: 2000 },
    );
  });

  test('for any number of JSON the answer is that of the rule written the plain way', () => {
    fc.assert(
      fc.property(numberToken, (token) => {
        expect(isJsonNumber(token)).toBe(true);
        expect(isReadBackAsWritten(token)).toBe(plainly(token));
      }),
      { numRuns: 5000 },
    );
  });

  test('zeros that say nothing change nothing: at the end of the fraction and in front of the exponent', () => {
    fc.assert(
      fc.property(numberToken, fc.integer({ min: 1, max: 30 }), (token, zeros) => {
        const [mantissa = '', exponent] = token.split(/[eE]/);
        const padded =
          (mantissa.includes('.') ? mantissa : mantissa + '.') +
          '0'.repeat(zeros) +
          (exponent === undefined
            ? ''
            : 'e' + exponent.replace(/^([+-]?)/, '$1' + '0'.repeat(zeros)));
        expect(isReadBackAsWritten(padded)).toBe(isReadBackAsWritten(token));
      }),
      { numRuns: 2000 },
    );
  });
});

describe('a text that is no number of JSON', () => {
  test.each([
    '',
    '-',
    '01',
    '1.',
    '.5',
    '--1',
    '+1',
    '1e',
    '1e+',
    '1e1.5',
    '0x10',
    'Infinity',
    'NaN',
    '1 ',
    ' 1',
    '1,5',
    '1_000',
  ])('%j is not a number, and is not read back', (text) => {
    expect(isJsonNumber(text)).toBe(false);
    expect(isReadBackAsWritten(text)).toBe(false);
  });

  test('a digit of another script is no digit', () => {
    const arabicOne = String.fromCodePoint(0x661);
    expect(isJsonNumber(arabicOne)).toBe(false);
    expect(isReadBackAsWritten('1e' + arabicOne)).toBe(false);
  });
});

describe('a token of any length is judged in one pass (ADR 0178)', () => {
  const MILLION = 1_000_000;
  /** Generous for one pass over a million characters, and far below what a big number would take. */
  const QUICK_MS = 250;
  const timed = (token: string): { answer: boolean; ms: number } => {
    const start = performance.now();
    const answer = isReadBackAsWritten(token);
    return { answer, ms: performance.now() - start };
  };

  test.each([
    ['a million nines', '9'.repeat(MILLION), false],
    ['one and a million zeros', '1' + '0'.repeat(MILLION), false],
    ['a million digits after the point', '0.' + '123456789'.repeat(MILLION / 9), false],
    ['an exponent of a thousand million', '1e999999999', false],
    ['an exponent of a million digits', '1e' + '9'.repeat(MILLION), false],
    ['an exponent of a million digits, below zero', '1e-' + '9'.repeat(MILLION), false],
    ['an exponent of sixteen digits', '1e1000000000000000', false],
    ['zero with an exponent of a million digits', '0e' + '9'.repeat(MILLION), true],
    ['zero written with a million zeros', '0.' + '0'.repeat(MILLION), true],
    [
      'one, behind a million zeros that an exponent takes back',
      '0.' + '0'.repeat(MILLION) + '1e' + String(MILLION + 1),
      true,
    ],
    [
      'one, before a million zeros that an exponent takes back',
      '1' + '0'.repeat(MILLION) + 'e-' + String(MILLION),
      true,
    ],
    ['an exponent with a million zeros in front', '1e' + '0'.repeat(MILLION) + '2', true],
  ])('%s', (_what, token, expected) => {
    const { answer, ms } = timed(token);
    expect(answer).toBe(expected);
    expect(ms).toBeLessThan(QUICK_MS);
  });
});
