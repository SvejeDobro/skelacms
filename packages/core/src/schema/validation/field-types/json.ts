import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import { MAX_JSON_BYTES } from '../../field-rules.ts';
import { baseFieldOptions, fieldId, number, strict } from '../field-schema-options.ts';

import type { ValidationPart } from './validation-part.ts';

// No `default`: it would be a value this validator had to hold to every
// rule of a write (plan repository, ADR 0174). The shape refuses the option.
export const JsonFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('json'),
    ...baseFieldOptions,
    maxBytes: Type.Optional(number),
  },
  strict,
);

export const jsonValidation: ValidationPart<'json'> = {
  schema: JsonFieldSchema,
  check: (field, { path, report }) => {
    // A definition may lower the limit and not raise it (ADR 0151).
    const { maxBytes } = field;
    if (
      maxBytes !== undefined &&
      (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_JSON_BYTES)
    ) {
      report(
        `${path}.maxBytes`,
        ERROR_CODES.CONFIG_INVALID_LIMIT,
        `The maxBytes of a json field is a whole number from 1 to ${String(MAX_JSON_BYTES)}; without one a value has at most ${String(MAX_JSON_BYTES)} bytes. Got ${String(maxBytes)}.`,
      );
    }
    // Nothing is compared with the value (ADR 0151). Refused when asked
    // for: `index: false` asks for nothing.
    if (field.index === true) {
      report(
        `${path}.index`,
        ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
        'A json field takes no index: no query looks into the value.',
      );
    }
    if (field.unique !== undefined) {
      report(
        `${path}.unique`,
        ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
        'A json field cannot be unique: two values are never compared.',
      );
    }
  },
  takesUnique: () => false,
  takesIndex: () => false,
  isSearchable: false,
  isSortableAsWritten: () => false,
  canBeTitle: () => false,
};
