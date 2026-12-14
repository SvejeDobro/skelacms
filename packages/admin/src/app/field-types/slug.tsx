import { TextField } from '../ui/text-field.tsx';

import type { FormPart } from './form-part.ts';

export const slugForm: FormPart = {
  control: ({ shared, texts }) => <TextField {...shared} description={texts.slugHint} />,
  ruleOf: (rule) => (rule === 'format' ? 'formatSlug' : rule),
  isLanguage: false,
};
