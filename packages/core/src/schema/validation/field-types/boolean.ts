import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import { baseFieldOptions, fieldId, flag, strict } from '../field-schema-options.ts';

import type { ValidationPart } from './validation-part.ts';

export const BooleanFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('boolean'),
    ...baseFieldOptions,
    default: Type.Optional(flag),
  },
  strict,
);

export const booleanValidation: ValidationPart<'boolean'> = {
  schema: BooleanFieldSchema,
  // Neither is of use on two values, and `unique` would allow a collection
  // two documents (plan repository, ADR 0147). Refused when asked for:
  // `index: false` asks for nothing.
  check: (field, { path, report }) => {
    if (field.index === true) {
      report(
        `${path}.index`,
        ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
        'A boolean field takes no index: an index on two values serves almost no query.',
      );
    }
    if (field.unique !== undefined) {
      report(
        `${path}.unique`,
        ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
        'A boolean field cannot be unique: the collection could hold two documents.',
      );
    }
  },
  takesUnique: () => false,
  takesIndex: () => false,
  isSearchable: false,
  isSortableAsWritten: () => true,
  canBeTitle: () => true,
};
