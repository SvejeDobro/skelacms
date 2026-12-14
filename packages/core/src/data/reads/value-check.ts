export type ValueRule = 'type' | 'tooLong' | 'invalidText' | 'option' | 'format';

export type ValueCheck =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly rule: ValueRule; readonly message: string };

export const refused = (rule: ValueRule, message: string): ValueCheck => ({
  ok: false,
  rule,
  message,
});
