import { TextField } from '../ui/text-field.tsx';

import type { FormPart } from './form-part.ts';

export const slugForm: FormPart<'slug'> = {
  control: ({ shared, texts }) => <TextField {...shared} description={texts.slugHint} />,
  shown: (_field, value) => value,
  ruleOf: (rule) => (rule === 'format' ? 'formatSlug' : rule),
  isLanguage: false,
};
