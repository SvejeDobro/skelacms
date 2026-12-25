import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { IntegerField } from '../../field-definition.ts';
import { isInteger32, MAX_INTEGER, MIN_INTEGER } from '../../field-rules.ts';
import { baseFieldOptions, fieldId, strict } from '../field-schema-options.ts';

import type { Report, ValidationPart } from './validation-part.ts';

const wholeNumber = Type.Integer({ description: 'a whole number' });

export const IntegerFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('integer'),
    ...baseFieldOptions,
    min: Type.Optional(wholeNumber),
    max: Type.Optional(wholeNumber),
    default: Type.Optional(wholeNumber),
  },
  strict,
);

/** Whether a number of a definition fits the field. Not a type guard: a number that does not fit is still shown. */
const fits = (value: number): boolean => isInteger32(value);

const RANGE = `from ${MIN_INTEGER} to ${MAX_INTEGER}`;

function checkInteger(field: IntegerField, path: string, report: Report): void {
  const { min, max } = field;
  const limits = [
    ['min', min],
    ['max', max],
  ] as const;
  for (const [option, value] of limits) {
    if (value !== undefined && !fits(value)) {
      report(
        `${path}.${option}`,
        ERROR_CODES.CONFIG_INVALID_LIMIT,
        `${option} (${value}) is outside what an integer field holds: a whole number ${RANGE}.`,
      );
    }
  }
  if (min !== undefined && max !== undefined && min > max) {
    report(`${path}.min`, ERROR_CODES.CONFIG_MIN_ABOVE_MAX, `min (${min}) is above max (${max}).`);
  }

  const value = field.default;
  if (value === undefined) return;
  if (!fits(value)) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is outside what an integer field holds: a whole number ${RANGE}.`,
    );
  } else if (min !== undefined && value < min) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is below min (${min}).`,
    );
  } else if (max !== undefined && value > max) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is above max (${max}).`,
    );
  }
}

export const integerValidation: ValidationPart<'integer'> = {
  schema: IntegerFieldSchema,
  check: (field, { path, report }) => {
    checkInteger(field, path, report);
  },
  takesUnique: () => true,
  takesIndex: () => true,
  isSearchable: false,
  isSortableAsWritten: () => true,
  canBeTitle: () => true,
};
