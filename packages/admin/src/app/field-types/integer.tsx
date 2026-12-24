import { TextField } from '../ui/text-field.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';

/** A whole number as an editor types one: digits, with a minus sign before them or none. */
const WHOLE = /^-?(?:0|[1-9][0-9]{0,15})$/;

export const integerForm: FormPart<'integer'> = {
  control: ({ field, shared, texts }) => {
    const hints = [
      ...(field.private ? [texts.privateField] : []),
      ...(field.min === undefined && field.max === undefined
        ? []
        : [`${field.min ?? '…'} – ${field.max ?? '…'}`]),
    ];
    return (
      <TextField
        {...shared}
        problems={sentencesOf(shared.placed)}
        numeric="whole"
        {...(hints.length === 0 ? {} : { description: hints.join(' ') })}
      />
    );
  },
  shown: (_field, value) => value,
  asTyped: (value) => (typeof value === 'number' ? String(value) : ''),
  // The number, when what was typed is one. Anything else goes as it was
  // typed, and the server answers that the field takes a whole number:
  // nothing is guessed here ("1 000", "5,5", "12abc").
  asSent: (typed) => {
    const text = typed.trim();
    const value = Number(text);
    return WHOLE.test(text) && Number.isSafeInteger(value) ? value : typed;
  },
  notSendable: () => undefined,
  ruleOf: (rule) => (rule === 'type' ? 'typeInteger' : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
