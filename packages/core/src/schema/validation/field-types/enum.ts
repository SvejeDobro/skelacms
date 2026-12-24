import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { EnumField } from '../../field-definition.ts';
import { MAX_ENUM_VALUE_LENGTH } from '../../field-rules.ts';
import { checkLocalizedText } from '../check-localized-text.ts';
import { baseFieldOptions, fieldId, LocalizedText, strict, text } from '../field-schema-options.ts';
import { quoteList } from '../quote-list.ts';

import type { Report, ValidationPart } from './validation-part.ts';

export const EnumFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('enum'),
    ...baseFieldOptions,
    options: Type.Array(Type.Object({ value: text, label: Type.Optional(LocalizedText) }, strict), {
      description: 'a list of options, each { value, label? }',
    }),
    default: Type.Optional(text),
  },
  strict,
);

function checkEnum(
  field: EnumField,
  path: string,
  locales: readonly string[],
  report: Report,
): void {
  const values = field.options.map((option) => option.value);

  if (values.length === 0) {
    report(
      `${path}.options`,
      ERROR_CODES.CONFIG_ENUM_WITHOUT_OPTIONS,
      'An enum needs at least one option.',
    );
  }

  field.options.forEach((option, index) => {
    if (values.indexOf(option.value) !== index) {
      report(
        `${path}.options[${index}].value`,
        ERROR_CODES.CONFIG_DUPLICATE_ENUM_VALUE,
        `The value "${option.value}" is already used by option ${values.indexOf(option.value)}.`,
      );
    }
    // The value is the author's, and may be long: the message does not repeat it.
    if (Array.from(option.value).length > MAX_ENUM_VALUE_LENGTH) {
      report(
        `${path}.options[${index}].value`,
        ERROR_CODES.CONFIG_INVALID_LIMIT,
        `The value of an option is at most ${MAX_ENUM_VALUE_LENGTH} characters long.`,
      );
    }
    checkLocalizedText(option.label, `${path}.options[${index}].label`, locales, report);
  });

  if (field.default !== undefined && !values.includes(field.default)) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `"${field.default}" is not one of the options: ${quoteList(values)}.`,
    );
  }
}

export const enumValidation: ValidationPart<'enum'> = {
  schema: EnumFieldSchema,
  check: (field, { path, locales, report }) => {
    checkEnum(field, path, locales, report);
  },
  takesUnique: true,
  takesIndex: () => true,
  isSearchable: false,
  // No value of an enum is longer than a sortable text (`MAX_ENUM_VALUE_LENGTH`).
  isSortableAsWritten: () => true,
  canBeTitle: true,
};
