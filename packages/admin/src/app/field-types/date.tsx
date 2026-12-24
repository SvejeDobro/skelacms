import { DateField } from '../ui/date-field.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

// The golden example of a field type in the admin (plan repository,
// ADR 0146): everything the admin knows of a date is in this object. Its
// control is a component of the `ui` layer, as every control is.
export const dateForm: FormPart<'date'> = {
  control: ({ field, shared, texts }) => (
    <DateField
      {...shared}
      problems={sentencesOf(shared.placed)}
      {...(field.private ? { description: texts.privateField } : {})}
    />
  ),
  shown: (_field, value) => value,
  asTyped: textAsTyped,
  asSent: (typed) => typed,
  notSendable: () => undefined,
  ruleOf: (rule) => (rule === 'format' ? 'formatDate' : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
