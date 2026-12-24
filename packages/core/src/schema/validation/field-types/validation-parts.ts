import type { FieldDefinition, FieldType } from '../../field-definition.ts';

import { booleanValidation } from './boolean.ts';
import { dateValidation } from './date.ts';
import { datetimeValidation } from './datetime.ts';
import { decimalValidation } from './decimal.ts';
import { enumValidation } from './enum.ts';
import { integerValidation } from './integer.ts';
import { jsonValidation } from './json.ts';
import { moneyValidation } from './money.ts';
import { slugValidation } from './slug.ts';
import { textValidation } from './text.ts';
import type { FieldAt, ValidationPart } from './validation-part.ts';

/**
 * What the config validator knows of every field type (plan repository,
 * ADR 0146). A type that is missing here does not compile.
 */
export const VALIDATION_PARTS = {
  text: textValidation,
  slug: slugValidation,
  enum: enumValidation,
  date: dateValidation,
  datetime: datetimeValidation,
  integer: integerValidation,
  decimal: decimalValidation,
  boolean: booleanValidation,
  money: moneyValidation,
  json: jsonValidation,
} satisfies { readonly [Type in FieldType]: ValidationPart<Type> };

/**
 * Checks the rules of the options of a field, by the part of its type.
 *
 * The one place of this layer that pairs a field with its part: the
 * compiler checks that every type has a case and that each field meets
 * the part of its own type.
 */
export function checkByType(field: FieldDefinition, at: FieldAt): void {
  switch (field.type) {
    case 'text':
      VALIDATION_PARTS.text.check(field, at);
      break;
    case 'slug':
      VALIDATION_PARTS.slug.check(field, at);
      break;
    case 'enum':
      VALIDATION_PARTS.enum.check(field, at);
      break;
    case 'date':
      VALIDATION_PARTS.date.check(field, at);
      break;
    case 'datetime':
      VALIDATION_PARTS.datetime.check(field, at);
      break;
    case 'integer':
      VALIDATION_PARTS.integer.check(field, at);
      break;
    case 'decimal':
      VALIDATION_PARTS.decimal.check(field, at);
      break;
    case 'boolean':
      VALIDATION_PARTS.boolean.check(field, at);
      break;
    case 'money':
      VALIDATION_PARTS.money.check(field, at);
      break;
    case 'json':
      VALIDATION_PARTS.json.check(field, at);
      break;
  }
}

/** What a part says of its type without being handed a field of it. */
export type ValidationFacts = Pick<
  ValidationPart<FieldType>,
  'isSearchable' | 'isSortableAsWritten' | 'takesUnique' | 'takesIndex' | 'canBeTitle'
>;

/** The facts of a type named by a text that may be no type at all. */
export function validationPartOf(type: unknown): ValidationFacts | undefined {
  const parts: Readonly<Record<string, ValidationFacts | undefined>> = VALIDATION_PARTS;
  return typeof type === 'string' && Object.hasOwn(parts, type) ? parts[type] : undefined;
}
