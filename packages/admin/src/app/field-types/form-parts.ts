import type { FieldType } from '@skelacms/sdk';

import { dateForm } from './date.tsx';
import { enumForm } from './enum.tsx';
import type { FormPart } from './form-part.ts';
import { slugForm } from './slug.tsx';
import { textForm } from './text.tsx';

/**
 * What the admin knows of every field type (plan repository, ADR 0146). A
 * type the core adds does not compile here until it has a part.
 */
export const FORM_PARTS = {
  text: textForm,
  slug: slugForm,
  enum: enumForm,
  date: dateForm,
} satisfies Readonly<Record<FieldType, FormPart>>;
