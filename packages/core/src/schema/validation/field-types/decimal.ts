import Type from 'typebox';

import {
  compareDecimals,
  DECIMAL_IN_WORDS,
  type DecimalFault,
  decimalFault,
} from '../../../data/decimal.ts';
import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { DecimalField } from '../../field-definition.ts';
import { baseFieldOptions, fieldId, strict } from '../field-schema-options.ts';

import type { Report, ValidationPart } from './validation-part.ts';

const decimal = Type.String({ description: `a decimal as a string: ${DECIMAL_IN_WORDS}` });
const wholeNumber = Type.Integer({ description: 'a whole number' });

export const DecimalFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('decimal'),
    ...baseFieldOptions,
    precision: wholeNumber,
    scale: wholeNumber,
    min: Type.Optional(decimal),
    max: Type.Optional(decimal),
    default: Type.Optional(decimal),
  },
  strict,
);

/** The most digits a `numeric` column of ours holds (plan repository, ADR 0150). */
const MAX_PRECISION = 38;

/** Why a decimal of a definition is no value of its field, in words. */
function inWords(fault: DecimalFault, field: DecimalField): string {
  switch (fault) {
    case 'format':
      return `is not a decimal. A decimal is ${DECIMAL_IN_WORDS}`;
    case 'scale':
      return `has more than ${field.scale} digits after the point, which is the scale of the field`;
    case 'precision':
      return `has more than ${field.precision - field.scale} digits before the point, which is what the precision and the scale of the field leave`;
  }
}

function checkDecimal(field: DecimalField, path: string, report: Report): void {
  const { precision, scale } = field;
  const hasPrecision = precision >= 1 && precision <= MAX_PRECISION;
  if (!hasPrecision) {
    report(
      `${path}.precision`,
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `precision (${precision}) is a whole number from 1 to ${MAX_PRECISION}: how many digits a value has at most.`,
    );
  }
  const hasScale = scale >= 0 && scale <= (hasPrecision ? precision : MAX_PRECISION);
  if (!hasScale) {
    report(
      `${path}.scale`,
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `scale (${scale}) is a whole number from 0 to the precision: how many of the digits stand after the point.`,
    );
  }
  // Whether a limit fits is asked of a column that can exist.
  if (!hasPrecision || !hasScale) return;

  const { min, max } = field;
  const limits = [
    ['min', min],
    ['max', max],
  ] as const;
  let fit = true;
  for (const [option, value] of limits) {
    const fault = value === undefined ? undefined : decimalFault(value, field);
    if (value !== undefined && fault !== undefined) {
      fit = false;
      report(
        `${path}.${option}`,
        ERROR_CODES.CONFIG_INVALID_LIMIT,
        `${option} ("${value}") ${inWords(fault, field)}.`,
      );
    }
  }
  // Compared on digits, never through a number (ADR 0150).
  if (fit && min !== undefined && max !== undefined && compareDecimals(min, max) > 0) {
    report(`${path}.min`, ERROR_CODES.CONFIG_MIN_ABOVE_MAX, `min (${min}) is above max (${max}).`);
  }

  const value = field.default;
  if (value === undefined) return;
  const fault = decimalFault(value, field);
  if (fault !== undefined) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default "${value}" ${inWords(fault, field)}.`,
    );
  } else if (fit && min !== undefined && compareDecimals(value, min) < 0) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is below min (${min}).`,
    );
  } else if (fit && max !== undefined && compareDecimals(value, max) > 0) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is above max (${max}).`,
    );
  }
}

export const decimalValidation: ValidationPart<'decimal'> = {
  schema: DecimalFieldSchema,
  check: (field, { path, report }) => {
    checkDecimal(field, path, report);
  },
  takesUnique: () => true,
  takesIndex: () => true,
  isSearchable: false,
  isSortableAsWritten: () => true,
  canBeTitle: () => true,
};
