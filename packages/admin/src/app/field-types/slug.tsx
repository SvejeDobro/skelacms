import { SOURCE } from '../texts/texts.ts';
import { TextField } from '../ui/text-field.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

export const slugForm: FormPart<'slug'> = {
  // The hint names the field the slug is made from (`from`, ADR 0064), as the form labels it.
  control: ({ field, shared, privateNote, texts, labelOfField }) => (
    <TextField
      {...shared}
      problems={sentencesOf(shared.placed)}
      description={[
        ...(field.private ? [privateNote] : []),
        texts.slugHint.replace(SOURCE, () => labelOfField(field.from)),
      ].join(' ')}
    />
  ),
  shown: (_field, value) => value,
  asTyped: textAsTyped,
  asSent: (typed) => typed,
  notSendable: () => undefined,
  ruleOf: (rule) => (rule === 'format' ? 'formatSlug' : rule),
  isLanguage: false,
  // Every slug has a source (ADR 0064).
  madeFrom: (field) => field.from,
};
