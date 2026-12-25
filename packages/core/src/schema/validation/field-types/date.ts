import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { DateField } from '../../field-definition.ts';
import { baseFieldOptions, date, fieldId, strict } from '../field-schema-options.ts';
import { isIsoDate } from '../identifiers.ts';

import type { Report, ValidationPart } from './validation-part.ts';

// The golden example of a field type in the validation layer (plan
// repository, ADR 0146): everything the config validator knows of a date is
// in this file.

export const DateFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('date'),
    ...baseFieldOptions,
    min: Type.Optional(date),
    max: Type.Optional(date),
    default: Type.Optional(date),
    defaultFrom: Type.Optional(Type.Literal('now', { description: '"now"' })),
  },
  strict,
);

function checkDate(field: DateField, path: string, report: Report): void {
  const limits = [
    ['min', field.min],
    ['max', field.max],
  ] as const;
  for (const [option, value] of limits) {
    if (value !== undefined && !isIsoDate(value)) {
      report(
        `${path}.${option}`,
        ERROR_CODES.CONFIG_INVALID_LIMIT,
        `"${value}" is not a date. A date is written as YYYY-MM-DD.`,
      );
    }
  }

  const { min, max } = field;
  const hasRange = min !== undefined && max !== undefined && isIsoDate(min) && isIsoDate(max);
  if (hasRange && min > max) {
    report(`${path}.min`, ERROR_CODES.CONFIG_MIN_ABOVE_MAX, `min (${min}) is after max (${max}).`);
  }

  const value = field.default;
  if (value === undefined) return;
  if (!isIsoDate(value)) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `"${value}" is not a date. A date is written as YYYY-MM-DD.`,
    );
  } else if (min !== undefined && isIsoDate(min) && value < min) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is before min (${min}).`,
    );
  } else if (max !== undefined && isIsoDate(max) && value > max) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is after max (${max}).`,
    );
  }
}

export const dateValidation: ValidationPart<'date'> = {
  schema: DateFieldSchema,
  check: (field, { path, report }) => {
    checkDate(field, path, report);
  },
  takesUnique: () => true,
  takesIndex: () => true,
  isSearchable: false,
  isSortableAsWritten: () => true,
  canBeTitle: () => true,
};
