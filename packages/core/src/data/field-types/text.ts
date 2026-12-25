import { MAX_SORTABLE_TEXT_LENGTH, PATTERN_FLAGS } from '../../schema/field-rules.ts';
import { textSchema } from '../../schema/field-types/text.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';
import { lengthOf, tooLong } from './text-length.ts';

export const textData: DataPart<'text'> = {
  kind: 'text',
  columnType: () => 'text',
  collation: null,
  checks: (field, column) => [
    ...(field.maxLength === undefined
      ? []
      : [{ rule: 'maxLength', column, max: field.maxLength } as const]),
    // An empty text is stored as no value (ADR 0097). The data layer
    // makes it so; the database holds the rule too.
    { rule: 'notEmpty', column },
  ],
  // It would need one collation per locale.
  isSafeTypeChange: () => false,
  carriesOver: () => undefined,
  listOf: () => undefined,
  members: undefined,
  indexMethod: () => undefined,
  notStorable: () => undefined,
  emptyStringIsNoValue: true,
  checkWrite: (name, field, value) => {
    const rules = textSchema.rules(field);
    const length = lengthOf(value);
    const long = tooLong(name, length, rules.maxLength);
    if (long !== undefined) return long;
    if (rules.minLength !== undefined && length < rules.minLength) {
      return {
        rule: 'minLength',
        message: `"${name}" is shorter than ${rules.minLength} characters.`,
      };
    }
    // Last, and only on a value that passed the length check. The rules
    // hold a pattern only for a field with a small maxLength (ADR 0061):
    // that bound is what limits how long a bad pattern can run.
    if (rules.pattern !== undefined && !new RegExp(rules.pattern, PATTERN_FLAGS).test(value)) {
      return { rule: 'pattern', message: `"${name}" does not match its pattern.` };
    }
    return undefined;
  },
  now: undefined,
  describe: (field, every) =>
    describedAs('text', every, {
      ...(field.multiline === true ? { multiline: true } : {}),
      ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
    }),
  readable: (field) => (field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
  read: {
    kind: 'text',
    operators: ['eq', 'ne', 'in', 'contains', 'startsWith', 'null'],
    checkValue: (_field, input) => ({ ok: true, value: input }),
    // Only when no value of it is longer than a sort key may be: the value
    // goes into the cursor, and a cursor has a limit (ADR 0081).
    isSortable: (field) =>
      field.maxLength !== undefined && field.maxLength <= MAX_SORTABLE_TEXT_LENGTH,
    emptyStringIsNoValue: true,
    ordersByLocale: true,
    comparedAs: 'bound',
    selectedAs: 'stored',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
