import { TextField } from '../ui/text-field.tsx';

import type { FormPart } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

export const slugForm: FormPart<'slug'> = {
  control: ({ shared, texts }) => <TextField {...shared} description={texts.slugHint} />,
  shown: (_field, value) => value,
  asTyped: textAsTyped,
  asSent: (typed) => typed,
  ruleOf: (rule) => (rule === 'format' ? 'formatSlug' : rule),
  isLanguage: false,
  // Every slug has a source (ADR 0064).
  filledByServer: () => true,
};
