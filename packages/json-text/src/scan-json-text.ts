import { isJsonNumber, keepsItsDigits } from './number-token.ts';

// The scan of a text before it is parsed (plan repository, ADR 0178): one
// pass from left to right, with no recursion and no value built. It knows
// three things of JSON: where a string starts and ends, the four brackets,
// and a number outside a string.
//
// IT IS NO PARSER, AND NEVER SAYS "THIS IS JSON". It refuses what it is
// sure of, and passes everything else on to the parser, which is called
// after it and refuses a text that is no JSON.

/** How deep a text may nest, the bracket at the top being 1 (ADR 0178). */
export const MAX_JSON_DEPTH = 32;

/** Why a text is refused: it nests too deep, or a number in it is not read back as written (ADR 0175). */
export type JsonTextRefusal = 'depth' | 'number';

const QUOTE = 34;
const BACKSLASH = 92;
const MINUS = 45;
const PLUS = 43;
const POINT = 46;
const ZERO = 48;
const NINE = 57;

// A double carries every decimal of at most 15 digits exactly as it was
// written, as long as the number is far from the ends of its range. A token
// like that is not looked at further: if it is a number it is read back as
// written, and if it is none the parser refuses it. Every other token is
// judged in full.

/** The digits a double always carries, counted from the first that is not zero. */
const DIGITS_ALWAYS_KEPT = 15;
/** With at most this many digits in all, the point moves the number by no more than so many places. */
const MOST_DIGITS_IN_ALL = 20;
/** An exponent up to this, either way, leaves such a number well inside the range of a double (1e-300 to 1e300). */
const MOST_EXPONENT = 280;

/**
 * Reads a text once and says why it is refused, or nothing.
 *
 * - `depth`: a bracket opens deeper than `maxDepth`.
 * - `number`: a number outside a string is not read back as written.
 *
 * Whichever comes first in the text is the answer. Inside a string nothing
 * counts: a string ends at a quote that no backslash took. A bracket that
 * closes nothing does not take the count below zero. A token that is no
 * number of JSON (`01`, `1.`, `--1`) is not judged: the parser refuses it.
 *
 * @param text what a client or an editor wrote, of any length and any content
 * @param maxDepth how deep it may nest; the bracket at the top is 1
 */
export function scanJsonText(
  text: string,
  maxDepth: number = MAX_JSON_DEPTH,
): JsonTextRefusal | undefined {
  let depth = 0;
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (code === QUOTE) {
      at += 1;
      while (at < text.length) {
        const inside = text.charCodeAt(at);
        if (inside === BACKSLASH) {
          at += 2;
        } else if (inside === QUOTE) {
          break;
        } else {
          at += 1;
        }
      }
      at += 1;
    } else if (code === 91 || code === 123) {
      depth += 1;
      if (depth > maxDepth) return 'depth';
      at += 1;
    } else if (code === 93 || code === 125) {
      if (depth > 0) depth -= 1;
      at += 1;
    } else if (code === MINUS || (code >= ZERO && code <= NINE)) {
      // The token: every character a number is made of. What stands next
      // to a number in JSON is none of them.
      let end = at;
      let digits = 0;
      let counted = 0;
      let exponent = 0;
      let exponentDigits = 0;
      let inExponent = false;
      for (; end < text.length; end += 1) {
        const part = text.charCodeAt(end);
        if (part >= ZERO && part <= NINE) {
          if (inExponent) {
            exponentDigits += 1;
            // More than three digits is past every limit here, whatever they are.
            if (exponentDigits <= 3) exponent = exponent * 10 + (part - ZERO);
          } else {
            digits += 1;
            if (counted > 0 || part !== ZERO) counted += 1;
          }
        } else if (part === 101 || part === 69) {
          inExponent = true;
        } else if (part !== MINUS && part !== PLUS && part !== POINT) {
          break;
        }
      }
      const isSurelyKept =
        counted <= DIGITS_ALWAYS_KEPT &&
        digits <= MOST_DIGITS_IN_ALL &&
        exponentDigits <= 3 &&
        exponent <= MOST_EXPONENT;
      if (!isSurelyKept) {
        const token = text.slice(at, end);
        if (isJsonNumber(token) && !keepsItsDigits(token)) return 'number';
      }
      at = end;
    } else {
      at += 1;
    }
  }
  return undefined;
}
