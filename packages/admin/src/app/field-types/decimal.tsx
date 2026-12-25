import type { Speech } from '../texts/texts-context.tsx';
import { COUNT, EXAMPLE, localeOf } from '../texts/texts.ts';
import { TextField } from '../ui/text-field.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

/**
 * A decimal as the API writes one (plan repository, ADR 0150): digits, a
 * point where it has decimals, no exponent, no sign but a minus, no zero
 * before a digit. The pattern of the core, which the server holds a value
 * to; here it only says whether a save is worth sending.
 */
const DECIMAL = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
/** No decimal is longer (ADR 0165), so nothing longer is tried against the pattern. */
const MAX_LENGTH = 41;

const POINT = '.';

/**
 * The sign a language of the interface writes between the whole part of a
 * number and its decimals: what a decimal is shown with, and the only sign
 * it is typed with (ADR 0166). Read from `Intl`, not written here.
 */
export function decimalSignOf(language: Speech['language']): string {
  const sign = new Intl.NumberFormat(localeOf(language))
    .formatToParts(1.5)
    .find((part) => part.type === 'decimal')?.value;
  if (sign === undefined) throw new Error('A language writes a number with a decimal sign.');
  return sign;
}

/**
 * A text with the decimal sign of a language and the point exchanged, one
 * for the other. In a language that writes a comma, `2,5` becomes `2.5`
 * **and `2.5` becomes `2,5`**, which is no decimal: the other sign is
 * never taken as the same (ADR 0166). It is its own inverse, so what was
 * typed is shown again exactly as it was typed.
 */
export function withSignsExchanged(text: string, sign: string): string {
  if (sign === POINT) return text;
  return Array.from(text, (character) =>
    character === sign ? POINT : character === POINT ? sign : character,
  ).join('');
}

// A number with decimals, as text (plan repository, ADR 0150, 0166). The
// form keeps the text of the API, with a point. The control shows it with
// the decimal sign of the language of the interface and takes that sign
// only: when it hands a text to the form it exchanges the two signs and
// changes nothing else. So what is typed rightly is the text of the API,
// what is typed with the other sign is a text the API refuses, and a value
// nobody touched is the text that came. Nothing is rounded, grouped or
// guessed here.
export const decimalForm: FormPart<'decimal'> = {
  control: ({ field, shared, privateNote, texts, language }) => {
    const sign = decimalSignOf(language);
    const written = (decimal: string): string => withSignsExchanged(decimal, sign);
    const hints = [
      ...(field.private ? [privateNote] : []),
      field.scale === 0
        ? texts.decimalWholeHint
        : texts.decimalHint
            .replace(EXAMPLE, () => written('2.5'))
            .replace(COUNT, () => String(field.scale)),
      ...(field.min === undefined && field.max === undefined
        ? []
        : [
            `${field.min === undefined ? '…' : written(field.min)} – ${field.max === undefined ? '…' : written(field.max)}`,
          ]),
    ];
    return (
      <TextField
        {...shared}
        problems={sentencesOf(shared.placed)}
        value={written(shared.value)}
        onChange={(typed) => {
          shared.onChange(withSignsExchanged(typed, sign));
        }}
        numeric="decimal"
        description={hints.join(' ')}
      />
    );
  },
  shown: (_field, value, _label, _texts, _moment, language) =>
    withSignsExchanged(value, decimalSignOf(language)),
  asTyped: textAsTyped,
  // The text of the form is the text of the API already.
  asSent: (typed) => typed,
  // The one thing of a typed value the browser stops a save for: a wrong
  // guess here would be saved as another number (`1.234` typed for a
  // thousand and more, in a language that groups thousands with a point).
  notSendable: (typed) =>
    typed.length <= MAX_LENGTH && DECIMAL.test(typed)
      ? undefined
      : { rule: 'formatDecimal', at: [] },
  ruleOf: (rule) => (rule === 'format' ? 'formatDecimal' : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
