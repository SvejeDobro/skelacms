import { jsonSchema } from '../../schema/field-types/json.ts';
import { type JsonFault, jsonBytes, jsonFault, jsonText } from '../json-value.ts';
import { refused } from '../reads/value-check.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

/** Each rule a walk of the value reports, in words that repeat nothing of the value. */
const IN_WORDS: Readonly<Record<JsonFault, string>> = {
  type: 'holds something that is no JSON',
  depth: 'nests deeper than 10 levels',
  invalidText: 'holds a string or a key with a character that is not text',
  number: 'holds a number that is not finite, or a whole number outside the safe range',
};

// One opaque value, a JSON object or a JSON list, in a `jsonb` column
// (plan repository, ADR 0151, 0174). Generic code has seen that the top is
// an object or a list, and that no key at any depth is one of the three
// that are never accepted, before anything here runs. What is left, in
// this order: one walk for what is inside, and the size last, so that
// nothing is written out as text before its depth is known.
//
// **A problem is at the field and nowhere deeper:** every further step
// would be a key or a position a client wrote (ADR 0170).
export const jsonData: DataPart<'json'> = {
  kind: 'json',
  columnType: () => 'jsonb',
  collation: null,
  // A row written past the data layer cannot hold a scalar or the JSON null.
  checks: (_field, column) => [{ rule: 'jsonTop', column }],
  isSafeTypeChange: () => false,
  carriesOver: () => undefined,
  listOf: () => undefined,
  members: undefined,
  indexMethod: () => undefined,
  notStorable: () => undefined,
  emptyStringIsNoValue: false,
  checkWrite: (name, field, value) => {
    const { maxBytes } = jsonSchema.rules(field);
    const tooLarge = {
      rule: 'tooLarge',
      message: `"${name}" is larger than ${String(maxBytes)} bytes as JSON text.`,
    } as const;
    // A value of more nodes than bytes it may have is too large unread (see `jsonFault`).
    const fault = jsonFault(value, maxBytes);
    if (fault === 'tooLarge') return tooLarge;
    if (fault !== undefined) return { rule: fault, message: `"${name}" ${IN_WORDS[fault]}.` };
    return jsonBytes(jsonText(value)) > maxBytes ? tooLarge : undefined;
  },
  now: undefined,
  describe: (_field, every) => describedAs('json', every, {}),
  readable: () => ({}),
  read: {
    kind: 'json',
    // Whether there is a value, and nothing about it (ADR 0151).
    operators: ['null'],
    // No operator hands a value to this type; `checkValue` of a query
    // refuses one before it gets here.
    checkValue: () => refused('type', 'A json field is compared with nothing.'),
    isSortable: () => false,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    comparedAs: 'bound',
    // Read as text by a cast, and parsed in one place (`jsonFromText`):
    // the driver is not asked what `jsonb` is.
    selectedAs: 'asText',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
