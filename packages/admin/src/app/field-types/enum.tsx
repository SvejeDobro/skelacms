import { Picker } from '../ui/picker.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';
import { textAsTyped } from './text-as-typed.ts';

export const enumForm: FormPart<'enum'> = {
  control: ({ field, shared, texts, label }) => (
    <Picker
      {...shared}
      problems={sentencesOf(shared.placed)}
      {...(field.private ? { description: texts.privateField } : {})}
      options={[
        { value: '', label: texts.notChosen },
        ...field.options.map((option) => ({
          value: option.value,
          label: label(option.label, option.value),
        })),
      ]}
    />
  ),
  // The label of the option. A value that is no option any more is shown as it is.
  shown: (field, value, label) => {
    const option = field.options.find((one) => one.value === value);
    return option === undefined ? value : label(option.label, option.value);
  },
  asTyped: textAsTyped,
  asSent: (typed) => typed,
  notSendable: () => undefined,
  ruleOf: (rule) => rule,
  isLanguage: false,
  madeFrom: () => undefined,
};
