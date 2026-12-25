import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

// Three states: true, false and no value (plan repository, ADR 0147).
// Generic code has seen that the value is `true` or `false` before anything
// here runs (ADR 0154), and there is nothing more to hold it to: 0, 1 and
// "true" never get this far. `false` is a value: it satisfies `required`.
export const booleanData: DataPart<'boolean'> = {
  kind: 'boolean',
  columnType: () => 'boolean',
  collation: null,
  checks: () => [],
  // Refused by the config validator before the storage model is asked.
  isSafeTypeChange: () => false,
  carriesOver: () => undefined,
  listOf: () => undefined,
  members: undefined,
  indexMethod: () => undefined,
  notStorable: () => undefined,
  emptyStringIsNoValue: false,
  checkWrite: () => undefined,
  now: undefined,
  describe: (_field, every) => describedAs('boolean', every, {}),
  readable: () => ({}),
  read: {
    kind: 'boolean',
    // No `in`: of two values it says nothing `eq` and `null` do not.
    operators: ['eq', 'ne', 'null'],
    checkValue: (_field, input) => ({ ok: true, value: input }),
    // `false` before `true`, as PostgreSQL orders them; empty last (ADR 0076).
    isSortable: () => true,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    // The driver returns a boolean as one: nothing to convert.
    comparedAs: 'bound',
    selectedAs: 'stored',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
