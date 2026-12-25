import type { EnumField } from '../../schema/field-definition.ts';
import { compareText } from '../compare-text.ts';
import type { ReadPart } from '../reads/read-part.ts';
import type { Found } from '../writes/write-rule.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

const valuesOf = (field: EnumField): string[] => field.options.map((option) => option.value);

/** The order of options is for the form. In the database they are a set. */
const sortedValuesOf = (field: EnumField): string[] => valuesOf(field).sort(compareText);

/**
 * The elements of a list of options against the field (plan repository,
 * ADR 0181): each is an option, and none stands twice. A problem is at the
 * position of the element, and of a repeat at the later one; nothing is
 * removed without a word. A message never repeats an element.
 */
function checkOptions(name: string, field: EnumField, elements: readonly string[]): Found[] {
  const options = new Set(valuesOf(field));
  const seen = new Set<string>();
  const found: Found[] = [];
  elements.forEach((element, position) => {
    if (!options.has(element)) {
      found.push({
        rule: 'option',
        at: [position],
        message: `Element ${position} of "${name}" is not one of the options of the field.`,
      });
    } else if (seen.has(element)) {
      found.push({
        rule: 'duplicate',
        at: [position],
        message: `Element ${position} of "${name}" is an option the list already holds.`,
      });
    }
    seen.add(element);
  });
  return found;
}

const optionOrNot: ReadPart<'text'>['checkValue'] = (field, input) =>
  field.options?.includes(input) === true
    ? { ok: true, value: input }
    : {
        ok: false,
        rule: 'option',
        message: 'The value is not one of the options of the field.',
      };

/**
 * How a query reads a list of options (plan repository, ADR 0182): a
 * filter asks whether the list holds one option, every one of several or
 * at least one of them, and whether there is a list at all. Nothing is
 * compared with the whole list, and nothing orders by it.
 */
export const optionListRead: ReadPart<'text'> = {
  kind: 'text',
  operators: ['has', 'hasAny', 'hasAll', 'null'],
  checkValue: optionOrNot,
  isSortable: () => false,
  emptyStringIsNoValue: false,
  ordersByLocale: false,
  comparedAs: 'bound',
  selectedAs: 'stored',
  canBeEmpty: true,
  isList: true,
  parts: undefined,
};

export const enumData: DataPart<'enum'> = {
  kind: 'text',
  // With `multiple` the value is a list of options (ADR 0181): at most as
  // many as there are options, which also follows from "none twice".
  listOf: (field) =>
    field.multiple === true
      ? {
          readAs: 'optionList',
          most: field.options.length,
          checkWrite: (name, elements) => checkOptions(name, field, elements),
        }
      : undefined,
  columnType: (field) => (field.multiple === true ? 'text[]' : 'text'),
  // Compared byte by byte (ADR 0077).
  collation: 'C',
  checks: (field, column) =>
    field.multiple === true
      ? [
          { rule: 'listOf', column, values: sortedValuesOf(field) },
          { rule: 'listShape', column },
        ]
      : [{ rule: 'oneOf', column, values: sortedValuesOf(field) }],
  isSafeTypeChange: () => false,
  // One option becomes a list of that one option (ADR 0183): no value is
  // lost and no row can refuse it. The other way a list of two has no
  // single value, so it is not named, and is refused.
  carriesOver: (from, to) => (from === 'text' && to === 'text[]' ? 'listOfOne' : undefined),
  members: undefined,
  // A list is served by a GIN index, which answers what its filter asks
  // and orders nothing (ADR 0182).
  indexMethod: (field) => (field.multiple === true ? 'gin' : 'btree'),
  notStorable: (field) => {
    if (field.options.some((option) => option.value.includes('\0'))) {
      return {
        option: 'options',
        message: 'An option value contains the NUL character, which PostgreSQL cannot store.',
      };
    }
    // The config validator refuses it (ADR 0181). Held here too: a unique
    // index over a list would be built without a word, and mean nothing.
    if (field.multiple === true && field.unique !== undefined) {
      return {
        option: 'unique',
        message: 'An enum with "multiple" takes no "unique": a list is never compared whole.',
      };
    }
    return undefined;
  },
  emptyStringIsNoValue: false,
  checkWrite: (name, field, value) =>
    field.options.some((option) => option.value === value)
      ? undefined
      : { rule: 'option', message: `"${name}" is not one of the options of the field.` },
  now: undefined,
  describe: (field, every) => {
    const options = field.options.map((option) => ({
      value: option.value,
      ...(option.label === undefined ? {} : { label: { ...option.label } }),
    }));
    return field.multiple === true
      ? describedAs('enum', every, { options, multiple: true as const })
      : describedAs('enum', every, { options });
  },
  readable: (field) => ({
    options: valuesOf(field),
    ...(field.multiple === true ? { maxItems: field.options.length } : {}),
  }),
  read: {
    kind: 'text',
    operators: ['eq', 'ne', 'in', 'null'],
    checkValue: optionOrNot,
    // No value of an enum is longer than a sort key may be: the config
    // validator sees to it (`MAX_ENUM_VALUE_LENGTH`).
    isSortable: () => true,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    comparedAs: 'bound',
    selectedAs: 'stored',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
