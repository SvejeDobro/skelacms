import { Picker } from '../ui/picker.tsx';
import { Switch } from '../ui/switch.tsx';

import { sentencesOf, type FormPart } from './form-part.ts';

const YES = 'true';
const NO = 'false';

// Three states: yes, no and not set (plan repository, ADR 0147, 0155). The
// form keeps them as the texts "true", "false" and the empty text.
export const booleanForm: FormPart<'boolean'> = {
  // A switch cannot say "not set", so it stands only where that cannot be
  // meant: the field is required, **and the document already holds a
  // value**. Until then the choice is of three, and "not set" leaves the
  // answer to the server: its default, or its sentence that the field is
  // required. A switch shown before anyone answered would say "no" for a
  // field whose default may be "yes". A field that is not required is
  // always the choice of three, with a default or without one: "not set"
  // is a state the API allows, and the admin does not take it away.
  control: ({ field, shared, privateNote, texts }) => {
    const { saved, value, onChange, placed, ...rest } = shared;
    const problems = sentencesOf(placed);
    const description = field.private ? { description: privateNote } : {};
    return field.required !== false && saved !== '' ? (
      <Switch
        {...rest}
        problems={problems}
        {...description}
        on={value === YES}
        onChange={(on) => {
          onChange(on ? YES : NO);
        }}
      />
    ) : (
      <Picker
        {...rest}
        problems={problems}
        {...description}
        value={value}
        onChange={onChange}
        options={[
          { value: '', label: texts.notSet },
          { value: YES, label: texts.yes },
          { value: NO, label: texts.no },
        ]}
      />
    );
  },
  shown: (_field, value, _label, texts) => (value === YES ? texts.yes : texts.no),
  asTyped: (value) => (typeof value === 'boolean' ? String(value) : ''),
  // The form holds nothing but these two; anything else goes as it is, for the server to refuse.
  asSent: (typed) => (typed === YES ? true : typed === NO ? false : typed),
  notSendable: () => undefined,
  ruleOf: (rule) => rule,
  isLanguage: false,
  madeFrom: () => undefined,
};
