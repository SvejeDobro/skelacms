/**
 * An amount of money as text (plan repository, ADR 0149): a whole number
 * in the smallest unit of its currency, with an optional minus sign. **No
 * JavaScript number ever holds an amount:** it is checked on its text and
 * compared as a `bigint`.
 */

/** The largest amount, 2^53 - 1: a client may make a number of its language of it without loss. */
export const MAX_AMOUNT = 9_007_199_254_740_991n;

/** The form of an amount. Linear: no nested quantifier. */
export const AMOUNT_PATTERN = '^-?(0|[1-9][0-9]*)$';

/** The longest amount in characters: the sign and the 16 digits of the largest. */
export const MAX_AMOUNT_LENGTH = 17;

export const AMOUNT_IN_WORDS =
  'whole, in the smallest unit of the currency, as digits with an optional minus sign and no leading zero';

const AMOUNT = new RegExp(AMOUNT_PATTERN, 'u');

export type AmountFault = 'format' | 'range';

/**
 * What is wrong with a text as an amount, if anything. The length is
 * looked at first, so that no text of any size is turned into a number.
 */
export function amountFault(text: string): AmountFault | undefined {
  if (text.length > MAX_AMOUNT_LENGTH) return AMOUNT.test(text.slice(0, 64)) ? 'range' : 'format';
  if (!AMOUNT.test(text)) return 'format';
  const amount = BigInt(text);
  return amount > MAX_AMOUNT || amount < -MAX_AMOUNT ? 'range' : undefined;
}

/**
 * Two amounts in order: negative, zero or positive, as a sort compares.
 * Both are amounts: `amountFault` found nothing.
 */
export function compareAmounts(left: string, right: string): number {
  const [one, other] = [BigInt(left), BigInt(right)];
  return one < other ? -1 : one > other ? 1 : 0;
}
