import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { TextField } from '../../field-definition.ts';
import {
  MAX_LENGTH_WITH_PATTERN,
  MAX_SORTABLE_TEXT_LENGTH,
  PATTERN_FLAGS,
} from '../../field-rules.ts';
import { baseFieldOptions, fieldId, flag, number, strict, text } from '../field-schema-options.ts';

import { countCharacters, isLength } from './lengths.ts';
import type { Report, ValidationPart } from './validation-part.ts';

export const TextFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('text'),
    ...baseFieldOptions,
    minLength: Type.Optional(number),
    maxLength: Type.Optional(number),
    pattern: Type.Optional(text),
    multiline: Type.Optional(flag),
    default: Type.Optional(text),
    defaultFrom: Type.Optional(Type.Literal('uuid', { description: '"uuid"' })),
  },
  strict,
);

function checkText(field: TextField, path: string, report: Report): void {
  const { minLength, maxLength } = field;

  if (minLength !== undefined && !isLength(minLength)) {
    report(
      `${path}.minLength`,
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `A length is a whole number, 0 or more. Got ${minLength}.`,
    );
  }
  if (maxLength !== undefined && !isLength(maxLength)) {
    report(
      `${path}.maxLength`,
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `A length is a whole number, 0 or more. Got ${maxLength}.`,
    );
  }
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
    report(
      `${path}.minLength`,
      ERROR_CODES.CONFIG_MIN_ABOVE_MAX,
      `minLength (${minLength}) is above maxLength (${maxLength}).`,
    );
  }

  let pattern: RegExp | undefined;
  if (field.pattern !== undefined) {
    if (maxLength === undefined) {
      report(
        `${path}.pattern`,
        ERROR_CODES.CONFIG_PATTERN_WITHOUT_MAX_LENGTH,
        `A field with a pattern needs a maxLength, of at most ${MAX_LENGTH_WITH_PATTERN}: ` +
          'the length of a value is the only limit on how long a pattern can run.',
      );
    } else if (isLength(maxLength) && maxLength > MAX_LENGTH_WITH_PATTERN) {
      report(
        `${path}.maxLength`,
        ERROR_CODES.CONFIG_PATTERN_WITHOUT_MAX_LENGTH,
        `A field with a pattern has a maxLength of at most ${MAX_LENGTH_WITH_PATTERN}. Got ${maxLength}.`,
      );
    }
    try {
      pattern = new RegExp(field.pattern, PATTERN_FLAGS);
    } catch (error) {
      report(
        `${path}.pattern`,
        ERROR_CODES.CONFIG_INVALID_PATTERN,
        `Not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const value = field.default;
  if (value === undefined) return;
  const length = countCharacters(value);
  const problem =
    minLength !== undefined && length < minLength
      ? `is shorter than minLength (${minLength})`
      : maxLength !== undefined && length > maxLength
        ? `is longer than maxLength (${maxLength})`
        : pattern !== undefined && !pattern.test(value)
          ? 'does not match the pattern'
          : undefined;
  if (problem !== undefined) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default "${value}" ${problem}.`,
    );
  }
}

export const textValidation: ValidationPart<'text'> = {
  schema: TextFieldSchema,
  check: (field, { path, report }) => {
    checkText(field, path, report);
  },
  takesUnique: () => true,
  takesIndex: () => true,
  isSearchable: true,
  // The value of a sort key goes into a cursor, so its length has a bound.
  isSortableAsWritten: ({ maxLength }) =>
    typeof maxLength === 'number' && maxLength <= MAX_SORTABLE_TEXT_LENGTH,
  canBeTitle: () => true,
};
