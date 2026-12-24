import { TextField } from '../ui/text-field.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';
import { isBlank, jsonAsSent, jsonAsTyped, jsonNotSendable } from './json-text.ts';

/** The rules of the server that read differently for a value of this type. */
const RULES: Readonly<Record<string, string>> = {
  type: 'jsonType',
  forbiddenKey: 'jsonForbiddenKey',
  invalidText: 'jsonInvalidText',
  tooLarge: 'jsonTooLarge',
  depth: 'jsonDepth',
  number: 'jsonNumber',
};

// One opaque value, typed as JSON text in a field of several lines (plan
// repository, ADR 0151, 0177). The form keeps the text; a text of spaces
// alone is no value. Beside a field that is not private the control says
// that all of it is published: nothing inside a json value is ever left
// out, and nothing technical can know what an editor put there.
//
// The text is in no language: it is not marked with the locale of the content.
export const jsonForm: FormPart<'json'> = {
  control: ({ field, shared, texts }) => (
    <TextField
      {...shared}
      problems={sentencesOf(shared.placed)}
      multiline
      onChange={(typed) => {
        shared.onChange(isBlank(typed) ? '' : typed);
      }}
      description={[
        field.private ? texts.privateField : texts.jsonPublishedWhole,
        texts.jsonHint,
      ].join(' ')}
    />
  ),
  // Where a value is only shown, it is the same text.
  shown: (_field, value) => value,
  asTyped: jsonAsTyped,
  asSent: jsonAsSent,
  notSendable: jsonNotSendable,
  ruleOf: (rule) => (Object.hasOwn(RULES, rule) ? (RULES[rule] ?? rule) : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
