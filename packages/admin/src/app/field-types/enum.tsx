import { Picker } from '../ui/picker.tsx';

import type { FormPart } from './form-part.ts';

export const enumForm: FormPart = {
  control: ({ field, shared, texts, label }) => (
    <Picker
      {...shared}
      options={[
        { value: '', label: texts.notChosen },
        ...(field.options ?? []).map((option) => ({
          value: option.value,
          label: label(option.label, option.value),
        })),
      ]}
    />
  ),
  ruleOf: (rule) => rule,
  isLanguage: false,
};
