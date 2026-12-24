// A decimal: a number written with digits and a point, as a `numeric`
// column and its limits hold it (plan repository, ADR 0150, 0165). This file
// is the only place that knows the form. Two decimals are compared as two
// scaled integers (`BigInt`), never through a JavaScript number, which
// cannot hold 38 digits.

/** A decimal as it is written: no exponent, no plus sign, no spaces, no zero before a digit. */
export const DECIMAL_PATTERN = '^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$';

/** 38 digits, a sign, a point and a leading zero (ADR 0165). Checked before the pattern is tried. */
export const MAX_DECIMAL_LENGTH = 41;

const FORM = new RegExp(DECIMAL_PATTERN);

/** Whether a text is a decimal. Its length is checked first. */
export function isDecimal(text: string): boolean {
  return text.length <= MAX_DECIMAL_LENGTH && FORM.test(text);
}

/** Why a text is no value of a `numeric(precision, scale)` column. */
export type DecimalFault = 'format' | 'scale' | 'precision';

/**
 * What keeps a text from being a value of a `numeric(precision, scale)`
 * column **as it is written**, or undefined when nothing does (ADR 0150).
 *
 * The digits that are written are counted, not the digits of the value:
 * `2.500` has three after the point and is no value where `scale` is 2,
 * although the number fits. Nothing is converted (ADR 0154), and a value
 * does not promise a precision its column does not keep. A zero that stands
 * alone before the point is no digit of the number: `0.5` is a value of
 * `numeric(2,2)`.
 */
export function decimalFault(
  text: string,
  numeric: { readonly precision: number; readonly scale: number },
): DecimalFault | undefined {
  if (!isDecimal(text)) return 'format';
  const unsigned = text.startsWith('-') ? text.slice(1) : text;
  const [whole = '', fraction = ''] = unsigned.split('.');
  if (fraction.length > numeric.scale) return 'scale';
  if ((whole === '0' ? 0 : whole.length) > numeric.precision - numeric.scale) return 'precision';
  return undefined;
}

/**
 * The pattern of exactly the texts that are values of a
 * `numeric(precision, scale)` column: what `decimalFault` lets through,
 * written for a reader of the description of an API (JSON Schema, OpenAPI).
 * The check itself does not go by it.
 */
export function decimalPatternOf(numeric: { precision: number; scale: number }): string {
  const before = numeric.precision - numeric.scale;
  const whole = before === 0 ? '0' : `(0|[1-9][0-9]{0,${String(before - 1)}})`;
  const fraction = numeric.scale === 0 ? '' : `(\\.[0-9]{1,${String(numeric.scale)}})?`;
  return `^-?${whole}${fraction}$`;
}

/** A decimal in words, for a message. */
export const DECIMAL_IN_WORDS = 'digits with a point where it has decimals, as "2.50"';

interface Digits {
  readonly isNegative: boolean;
  /** The digits before the point, without zeros at their start: empty for zero. */
  readonly whole: string;
  /** The digits after the point, without zeros at their end. */
  readonly fraction: string;
}

function digitsOf(text: string): Digits {
  if (!isDecimal(text)) throw new TypeError('Not a decimal.');
  const unsigned = text.startsWith('-') ? text.slice(1) : text;
  const [whole = '', fraction = ''] = unsigned.split('.');
  const digits = {
    whole: whole === '0' ? '' : whole,
    fraction: fraction.replace(/0+$/, ''),
  };
  // Every zero is one zero: "-0.00" is "0".
  const isZero = digits.whole === '' && digits.fraction === '';
  return { ...digits, isNegative: text.startsWith('-') && !isZero };
}

/**
 * A decimal in its shortest form: no zeros at the end, no point when
 * nothing follows it, `0` for every zero. The form in which the storage
 * model holds a limit, so that `0.5` and `0.50` are one limit (ADR 0165).
 *
 * @throws TypeError when the text is not a decimal
 */
export function shortestDecimal(text: string): string {
  const { isNegative, whole, fraction } = digitsOf(text);
  return `${isNegative ? '-' : ''}${whole === '' ? '0' : whole}${fraction === '' ? '' : `.${fraction}`}`;
}

/**
 * Compares two decimals by value, exactly: negative, zero or positive, as a
 * comparator. `0.5` and `0.50` are equal, and so are `-0` and `0`.
 *
 * @throws TypeError when one of the texts is not a decimal
 */
export function compareDecimals(left: string, right: string): number {
  const [first, second] = [digitsOf(left), digitsOf(right)];
  const scale = Math.max(first.fraction.length, second.fraction.length);
  const scaled = (digits: Digits): bigint => {
    const value = BigInt(`${digits.whole}${digits.fraction.padEnd(scale, '0')}` || '0');
    return digits.isNegative ? -value : value;
  };
  const [one, other] = [scaled(first), scaled(second)];
  return one < other ? -1 : one > other ? 1 : 0;
}

/**
 * Whether a decimal fits `numeric(precision, scale)` as it is, with nothing
 * rounded: no more digits after the point than `scale`, and no more before
 * it than `precision − scale`. Zeros that change nothing are not counted.
 *
 * @throws TypeError when the text is not a decimal
 */
export function fitsNumeric(
  text: string,
  numeric: { readonly precision: number; readonly scale: number },
): boolean {
  const { whole, fraction } = digitsOf(text);
  return fraction.length <= numeric.scale && whole.length <= numeric.precision - numeric.scale;
}

/**
 * A decimal with exactly `scale` digits after the point, which is how
 * PostgreSQL prints a value of such a column: `0.5` with 2 is `0.50`.
 *
 * @throws TypeError when the text is not a decimal
 * @throws RangeError when it has more digits after the point than `scale`: nothing is rounded
 */
export function decimalWithScale(text: string, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 38) {
    throw new RangeError('A scale is a whole number from 0 to 38.');
  }
  const { isNegative, whole, fraction } = digitsOf(text);
  if (fraction.length > scale) {
    throw new RangeError(`The decimal has more than ${scale} digits after the point.`);
  }
  return `${isNegative ? '-' : ''}${whole === '' ? '0' : whole}${scale === 0 ? '' : `.${fraction.padEnd(scale, '0')}`}`;
}
