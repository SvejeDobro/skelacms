import type { ScalarValue } from '../value-kind.ts';

export type ValueRule =
  | 'type'
  | 'tooLong'
  | 'invalidText'
  | 'option'
  | 'format'
  /** A decimal with more digits after the point, or before it, than the field it is compared with holds. */
  | 'scale'
  | 'precision'
  /** An amount outside the range every amount has (ADR 0149). */
  | 'range';

export type ValueCheck =
  | { readonly ok: true; readonly value: ScalarValue }
  | { readonly ok: false; readonly rule: ValueRule; readonly message: string };

export const refused = (rule: ValueRule, message: string): ValueCheck => ({
  ok: false,
  rule,
  message,
});
