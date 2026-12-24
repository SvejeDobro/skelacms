import { TextField } from '../ui/text-field.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

export const textForm: FormPart<'text'> = {
  control: ({ field, shared, locale, texts }) => {
    const hints = [
      ...(field.private ? [texts.privateField] : []),
      ...(field.maxLength === undefined
        ? []
        : [`${Array.from(shared.value).length} / ${field.maxLength}`]),
    ];
    return (
      <TextField
        {...shared}
        problems={sentencesOf(shared.placed)}
        multiline={field.multiline === true}
        // A localized text is in the locale being edited, whatever the language of the interface.
        {...(field.localized ? { lang: locale } : {})}
        {...(hints.length === 0 ? {} : { description: hints.join(' ') })}
      />
    );
  },
  shown: (_field, value) => value,
  asTyped: textAsTyped,
  asSent: (typed) => typed,
  notSendable: () => undefined,
  ruleOf: (rule) => rule,
  isLanguage: true,
  madeFrom: () => undefined,
};
