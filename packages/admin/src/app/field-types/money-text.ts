// An amount of money between the two ways it is written (plan repository,
// ADR 0149, 0172): in main units, as an editor types it ("21.50"), and in
// the smallest unit, as the API takes it ("2150"). **Work on the text
// alone: no JavaScript number is made of an amount**, so no float stands
// between what was typed and what is saved.
//
// Both texts here are written with a point. The sign of the language of
// the interface is the control's to exchange (ADR 0166).

/** An amount in main units: digits, a point where it has decimals, a minus or none. The rule of a decimal (ADR 0166). */
const MAIN_UNITS = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;
/** An amount in the smallest unit, as the API writes one. */
const SMALLEST_UNIT = /^(-?)(0|[1-9][0-9]*)$/;
/** The largest amount there is, either way: 2^53 - 1 of the smallest unit (ADR 0149). */
const MAX_AMOUNT = 9_007_199_254_740_991n;
/** Nothing longer is tried against a pattern. */
const MAX_LENGTH = 24;

/** Why a typed amount is no amount of a currency. */
export type AmountFault = 'formatDecimal' | 'moneyDecimals' | 'range';

/**
 * The amount in the smallest unit, from one typed in main units, for a
 * currency with this many decimals: the digits after the point are padded
 * to the decimals and the point is dropped. Fewer decimals than the
 * currency has are fine; **more are a fault, never rounded**.
 */
export function toSmallestUnit(
  typed: string,
  decimals: number,
): { readonly amount: string } | { readonly fault: AmountFault } {
  const match = typed.length <= MAX_LENGTH ? MAIN_UNITS.exec(typed) : null;
  if (match === null) return { fault: 'formatDecimal' };
  const [, minus = '', whole = '', fraction = ''] = match;
  if (fraction.length > decimals) return { fault: 'moneyDecimals' };
  const digits = (whole + fraction.padEnd(decimals, '0')).replace(/^0+(?=[0-9])/, '');
  if (BigInt(digits) > MAX_AMOUNT) return { fault: 'range' };
  // Nothing is "minus nothing".
  return { amount: digits === '0' ? digits : minus + digits };
}

/**
 * The amount in main units, from one in the smallest unit, with exactly
 * the decimals of the currency. `undefined` for a text that is no amount.
 */
export function toMainUnits(amount: string, decimals: number): string | undefined {
  const match = amount.length <= MAX_LENGTH ? SMALLEST_UNIT.exec(amount) : null;
  if (match === null) return undefined;
  const [, minus = '', digits = ''] = match;
  if (decimals === 0) return minus + digits;
  const padded = digits.padStart(decimals + 1, '0');
  return `${minus}${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
}

/**
 * What a form keeps for a money field: the amount in main units, a space,
 * the code of the currency ("21.50 EUR"). One text, as the form keeps
 * every value; the empty text is "no value". A code has no space in it,
 * so the last space divides the two whatever was typed as the amount.
 */
export function joined(amount: string, currency: string): string {
  return `${amount} ${currency}`;
}

export function divided(text: string): { readonly amount: string; readonly currency: string } {
  const at = text.lastIndexOf(' ');
  return at < 0
    ? { amount: text, currency: '' }
    : { amount: text.slice(0, at), currency: text.slice(at + 1) };
}
