import { DateField } from '../ui/date-field.tsx';

import type { FormPart } from './form-part.ts';

// The golden example of a field type in the admin (plan repository,
// ADR 0146): everything the admin knows of a date is in this object. Its
// control is a component of the `ui` layer, as every control is.
export const dateForm: FormPart<'date'> = {
  control: ({ shared }) => <DateField {...shared} />,
  shown: (_field, value) => value,
  ruleOf: (rule) => (rule === 'format' ? 'formatDate' : rule),
  isLanguage: false,
};
