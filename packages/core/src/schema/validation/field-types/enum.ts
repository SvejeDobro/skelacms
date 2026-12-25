import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { EnumField } from '../../field-definition.ts';
import { MAX_ENUM_VALUE_LENGTH, MAX_OPTIONS_OF_A_LIST } from '../../field-rules.ts';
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
    multiple: Type.Optional(Type.Boolean({ description: 'true or false' })),
    default: Type.Optional(
      Type.Union([text, Type.Array(text)], {
        description: 'an option value, or with "multiple" a list of them',
      }),
    ),
  },
  strict,
);

/** Whether a field is written with `multiple: true`: its value is then a list of options (ADR 0181). */
function isMultiple(field: object): boolean {
  return 'multiple' in field && field.multiple === true;
}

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

  if (field.multiple === true) {
    checkList(field, values, path, report);
    return;
  }
  const { default: value } = field;
  if (value === undefined) return;
  if (typeof value !== 'string') {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      'The default of an enum is one option value. A list of them is the default of an enum with "multiple: true".',
    );
  } else if (!values.includes(value)) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `"${value}" is not one of the options: ${quoteList(values)}.`,
    );
  }
}

/** What an enum with `multiple` must keep beyond what every enum keeps (ADR 0181). */
function checkList(
  field: EnumField,
  values: readonly string[],
  path: string,
  report: Report,
): void {
  if (values.length > MAX_OPTIONS_OF_A_LIST) {
    report(
      `${path}.options`,
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `An enum with "multiple" has at most ${MAX_OPTIONS_OF_A_LIST} options. This one has ${values.length}.`,
    );
  }
  // No question about a whole list has an answer in an index (ADR 0182).
  if (field.unique !== undefined) {
    report(
      `${path}.unique`,
      ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
      'An enum with "multiple" does not take "unique": its value is a list, and a list is never compared whole.',
    );
  }

  const { default: value } = field;
  if (value === undefined) return;
  // The rules of a write (ADR 0181): a list, not empty, of options, none twice.
  if (typeof value === 'string') {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      'The default of an enum with "multiple" is a list of option values, for example ["a", "b"].',
    );
    return;
  }
  if (value.length === 0) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      'The default of an enum with "multiple" names at least one option: an empty list is no value. Leave "default" out instead.',
    );
  }
  value.forEach((one, index) => {
    if (!values.includes(one)) {
      report(
        `${path}.default[${index}]`,
        ERROR_CODES.CONFIG_INVALID_DEFAULT,
        `"${one}" is not one of the options: ${quoteList(values)}.`,
      );
    } else if (value.indexOf(one) !== index) {
      report(
        `${path}.default[${index}]`,
        ERROR_CODES.CONFIG_INVALID_DEFAULT,
        `"${one}" is already element ${value.indexOf(one)} of the default. A value names an option once.`,
      );
    }
  });
}

export const enumValidation: ValidationPart<'enum'> = {
  schema: EnumFieldSchema,
  check: (field, { path, locales, report }) => {
    checkEnum(field, path, locales, report);
  },
  // A list is never compared whole (ADR 0180): it is in no `unique` and no
  // index of a collection, orders no list and is no title (ADR 0181, 0182).
  takesUnique: (field) => !isMultiple(field),
  takesIndex: (field) => !isMultiple(field),
  isSearchable: false,
  // No value of an enum is longer than a sortable text (`MAX_ENUM_VALUE_LENGTH`).
  isSortableAsWritten: (field) => !isMultiple(field),
  canBeTitle: (field) => !isMultiple(field),
};
