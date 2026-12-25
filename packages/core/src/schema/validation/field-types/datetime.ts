import Type from 'typebox';

import { INSTANT_IN_WORDS, isInstant } from '../../../data/instant.ts';
import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { DatetimeField } from '../../field-definition.ts';
import { baseFieldOptions, fieldId, strict } from '../field-schema-options.ts';

import type { Report, ValidationPart } from './validation-part.ts';

const instant = Type.String({ description: `an instant ${INSTANT_IN_WORDS}` });

// The option `zone` is reserved (plan repository, ADR 0152): the schema is
// strict, so a definition that names it is refused as one with an option
// this type does not have.
export const DatetimeFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('datetime'),
    ...baseFieldOptions,
    min: Type.Optional(instant),
    max: Type.Optional(instant),
    defaultFrom: Type.Optional(Type.Literal('now', { description: '"now"' })),
  },
  strict,
);

function checkDatetime(field: DatetimeField, path: string, report: Report): void {
  const limits = [
    ['min', field.min],
    ['max', field.max],
  ] as const;
  for (const [option, value] of limits) {
    if (value !== undefined && !isInstant(value)) {
      report(
        `${path}.${option}`,
        ERROR_CODES.CONFIG_INVALID_LIMIT,
        `"${value}" is not an instant. An instant is ${INSTANT_IN_WORDS}.`,
      );
    }
  }

  const { min, max } = field;
  // Two instants in the one form compare as texts: the form has a fixed
  // width and its parts stand from the largest to the smallest.
  if (min !== undefined && max !== undefined && isInstant(min) && isInstant(max) && min > max) {
    report(`${path}.min`, ERROR_CODES.CONFIG_MIN_ABOVE_MAX, `min (${min}) is after max (${max}).`);
  }
}

export const datetimeValidation: ValidationPart<'datetime'> = {
  schema: DatetimeFieldSchema,
  check: (field, { path, report }) => {
    checkDatetime(field, path, report);
  },
  takesUnique: () => true,
  takesIndex: () => true,
  isSearchable: false,
  isSortableAsWritten: () => true,
  canBeTitle: () => true,
};
