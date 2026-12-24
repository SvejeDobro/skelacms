import type { FieldDescription, FieldDescriptionByType, FieldType } from '@skelacms/sdk';

import { booleanForm } from './boolean.tsx';
import { dateForm } from './date.tsx';
import { datetimeForm } from './datetime.tsx';
import { decimalForm } from './decimal.tsx';
import { enumForm } from './enum.tsx';
import type { FormPart } from './form-part.ts';
import { integerForm } from './integer.tsx';
import { jsonForm } from './json.tsx';
import { moneyForm } from './money.tsx';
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
  datetime: datetimeForm,
  integer: integerForm,
  decimal: decimalForm,
  boolean: booleanForm,
  money: moneyForm,
  json: jsonForm,
} satisfies { readonly [Type in FieldType]: FormPart<Type> };

/** What is done with a field and the part of its type. */
export type WithFormPart<Result> = <Type extends FieldType>(
  part: FormPart<Type>,
  field: FieldDescriptionByType[Type],
) => Result;

/**
 * Hands a field and the part of its type to `handle`.
 *
 * The one place of the admin that pairs the two: the compiler checks that
 * every type has a case and that each field meets the part of its own
 * type. Nothing else in the admin asks what type a field is.
 */
export function withFormPart<Result>(
  field: FieldDescription,
  handle: WithFormPart<Result>,
): Result {
  switch (field.type) {
    case 'text':
      return handle(FORM_PARTS.text, field);
    case 'slug':
      return handle(FORM_PARTS.slug, field);
    case 'enum':
      return handle(FORM_PARTS.enum, field);
    case 'date':
      return handle(FORM_PARTS.date, field);
    case 'datetime':
      return handle(FORM_PARTS.datetime, field);
    case 'integer':
      return handle(FORM_PARTS.integer, field);
    case 'decimal':
      return handle(FORM_PARTS.decimal, field);
    case 'boolean':
      return handle(FORM_PARTS.boolean, field);
    case 'money':
      return handle(FORM_PARTS.money, field);
    case 'json':
      return handle(FORM_PARTS.json, field);
  }
}
