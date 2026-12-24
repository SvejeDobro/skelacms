import { compareText } from '../compare-text.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

export const enumData: DataPart<'enum'> = {
  kind: 'text',
  columnType: () => 'text',
  // Compared byte by byte (ADR 0077).
  collation: 'C',
  checks: (field, column) => [
    {
      rule: 'oneOf',
      column,
      // The order of options is for the form. In the database they are a set.
      values: field.options.map((option) => option.value).sort(compareText),
    },
  ],
  isSafeTypeChange: () => false,
  members: undefined,
  canBeIndexed: true,
  notStorable: (field) =>
    field.options.some((option) => option.value.includes('\0'))
      ? {
          option: 'options',
          message: 'An option value contains the NUL character, which PostgreSQL cannot store.',
        }
      : undefined,
  emptyStringIsNoValue: false,
  checkWrite: (name, field, value) =>
    field.options.some((option) => option.value === value)
      ? undefined
      : { rule: 'option', message: `"${name}" is not one of the options of the field.` },
  now: undefined,
  describe: (field, every) =>
    describedAs('enum', every, {
      options: field.options.map((option) => ({
        value: option.value,
        ...(option.label === undefined ? {} : { label: { ...option.label } }),
      })),
    }),
  readable: (field) => ({ options: field.options.map((option) => option.value) }),
  read: {
    kind: 'text',
    operators: ['eq', 'ne', 'in', 'null'],
    checkValue: (field, input) =>
      field.options?.includes(input) === true
        ? { ok: true, value: input }
        : {
            ok: false,
            rule: 'option',
            message: 'The value is not one of the options of the field.',
          },
    // No value of an enum is longer than a sort key may be: the config
    // validator sees to it (`MAX_ENUM_VALUE_LENGTH`).
    isSortable: () => true,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    comparedAs: 'bound',
    selectedAs: 'stored',
    canBeEmpty: true,
    parts: undefined,
  },
};
