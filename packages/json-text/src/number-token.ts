// The rule of a number (plan repository, ADR 0175): a number passes when
// the text it was written as and the text JavaScript writes the parsed
// number as are the same number, compared as decimals. So `1e2`, `0.10`
// and `-0` pass, and `1.0000000000000001`, `9007199254740993` and `1e400`
// do not: a double carries none of them.
//
// Decided in one pass over the characters of the token (ADR 0178): no big
// number is made, no exponent is written out, and `Number` is never handed
// the token itself, however long it is.

/** The most digits the shortest text of a double has. A token with more, zeros aside, is no double. */
const MOST_DIGITS = 17;
/** An exponent of more digits than this is not read: no sum with it would be exact. */
const MOST_EXPONENT_DIGITS = 15;

const ZERO = 48;
const NINE = 57;

/**
 * A decimal as its digits without the zeros in front and at the end, and
 * the power of ten of the place before the first of them: `0.<digits> ×
 * 10^place`. No digits is zero.
 */
interface Decimal {
  readonly isNegative: boolean;
  readonly digits: string;
  readonly place: number;
}

/**
 * Reads a number as JSON or JavaScript writes one: a sign, digits, a point
 * and digits, `e` or `E` with a sign and digits. Nothing when the text is
 * not that, when more than {@link MOST_DIGITS} digits are left, or when the
 * exponent has more than {@link MOST_EXPONENT_DIGITS}: "nothing" is always
 * read as "refuse".
 */
function decimalOf(text: string): Decimal | undefined {
  let at = 0;
  const isNegative = text.charCodeAt(0) === 45;
  if (isNegative) at = 1;

  // The digits before the point and after it, as one run. Kept: from the
  // first digit that is not zero to the last that is not. Nothing is
  // copied while the token is read: two places in it are remembered.
  let count = 0;
  let beforePoint = 0;
  let hasPoint = false;
  let first = -1;
  let last = -1;
  let firstAt = -1;
  let lastAt = -1;
  for (; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code >= ZERO && code <= NINE) {
      if (!hasPoint) beforePoint += 1;
      if (code !== ZERO) {
        if (first === -1) {
          first = count;
          firstAt = at;
        }
        last = count;
        lastAt = at;
      }
      count += 1;
    } else if (code === 46 && !hasPoint) {
      hasPoint = true;
    } else {
      break;
    }
  }
  if (count === 0) return undefined;
  const length = last - first + 1;
  if (first !== -1 && length > MOST_DIGITS) return undefined;
  // At most 17 digits and perhaps the point between them.
  const between = first === -1 ? '' : text.slice(firstAt, lastAt + 1);
  const kept = between.length === length ? between : between.replace('.', '');

  let exponent = 0;
  if (at < text.length) {
    const mark = text.charCodeAt(at);
    if (mark !== 101 && mark !== 69) return undefined;
    at += 1;
    const sign = text.charCodeAt(at);
    const isDown = sign === 45;
    if (isDown || sign === 43) at += 1;
    if (at >= text.length) return undefined;
    while (text.charCodeAt(at) === ZERO) at += 1;
    // Of a zero the exponent says nothing, however long it is.
    if (first !== -1) {
      if (text.length - at > MOST_EXPONENT_DIGITS) return undefined;
      for (let index = at; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < ZERO || code > NINE) return undefined;
        exponent = exponent * 10 + (code - ZERO);
      }
      if (isDown) exponent = -exponent;
    } else {
      for (let index = at; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < ZERO || code > NINE) return undefined;
      }
    }
  }

  if (first === -1) return { isNegative, digits: '', place: 0 };
  return { isNegative, digits: kept, place: beforePoint - first + exponent };
}

/** A number as JSON writes one, and nothing else. Anchored, and each part is read once. */
const JSON_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

/** Whether a text is a number as JSON writes one. */
export const isJsonNumber = (text: string): boolean => JSON_NUMBER.test(text);

/**
 * Whether a number token of JSON is read back as it was written: whether a
 * double carries exactly the digits it has.
 *
 * For a text that is no number of JSON the answer is `false`, in the same
 * linear time.
 *
 * @param token a number as it stands in the text, for example `-12.50e3`
 */
export function isReadBackAsWritten(token: string): boolean {
  return isJsonNumber(token) && keepsItsDigits(token);
}

/**
 * The same for a text that is known to be a number of JSON: the scan asks
 * {@link isJsonNumber} itself, and does not ask twice.
 */
export function keepsItsDigits(token: string): boolean {
  const written = decimalOf(token);
  if (written === undefined) return false;
  // Zero, with any sign and any exponent: read back as 0.
  if (written.digits === '') return true;

  // At most 17 digits and a whole number: a short text, whatever the token was.
  const value = Number(`0.${written.digits}e${String(written.place)}`);
  if (!Number.isFinite(value) || value === 0) return false;
  const back = decimalOf(String(value));
  return back?.digits === written.digits && back.place === written.place;
}
