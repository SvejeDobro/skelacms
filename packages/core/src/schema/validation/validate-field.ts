import { ERROR_CODES, type ErrorCode } from '../../errors/error-codes.ts';
import type {
  DateField,
  EnumField,
  FieldDefinition,
  FieldDefinitions,
  FieldType,
  LocalizedText,
  SlugField,
  TextField,
} from '../field-definition.ts';
import { isIsoDate } from './identifiers.ts';
import { quoteList } from './quote-list.ts';

/** Reports one issue. The caller knows the collection; the path is relative to it. */
export type Report = (path: string, code: ErrorCode, message: string) => void;

/** Every field type, as an object so the compiler fails when one is missing. */
const FIELD_TYPES: Record<FieldType, true> = { text: true, slug: true, enum: true, date: true };

/** Which generators `defaultFrom` accepts, per field type. */
const DEFAULT_GENERATORS: Record<FieldType, readonly string[]> = {
  text: ['uuid'],
  date: ['now'],
  slug: [],
  enum: [],
};

const UNIQUE_SCOPES: readonly string[] = ['locale'];

function isKnownType(type: string): type is FieldType {
  return Object.hasOwn(FIELD_TYPES, type);
}

/** Checks that every locale in a label or description is a configured one. */
export function checkLocalizedText(
  text: LocalizedText | undefined,
  path: string,
  locales: readonly string[],
  report: Report,
): void {
  for (const locale of Object.keys(text ?? {})) {
    if (!locales.includes(locale)) {
      report(
        `${path}.${locale}`,
        ERROR_CODES.CONFIG_UNKNOWN_LOCALE,
        `"${locale}" is not a configured locale. Configured locales: ${quoteList(locales)}.`,
      );
    }
  }
}

/**
 * Checks one field: the options every type shares, then those of its type.
 * Its `id` and its name are checked by the caller, which sees all collections.
 */
export function validateField(
  name: string,
  field: FieldDefinition,
  fields: FieldDefinitions,
  locales: readonly string[],
  report: Report,
): void {
  const path = `fields.${name}`;
  const type: string = field.type;

  if (!isKnownType(type)) {
    report(
      `${path}.type`,
      ERROR_CODES.CONFIG_UNKNOWN_FIELD_TYPE,
      `"${type}" is not a field type. Field types: ${quoteList(Object.keys(FIELD_TYPES))}.`,
    );
    return;
  }

  checkLocalizedText(field.label, `${path}.label`, locales, report);
  checkLocalizedText(field.description, `${path}.description`, locales, report);
  checkUnique(field, path, report);
  checkLive(field, path, report);
  checkDefaults(field, path, report);

  switch (field.type) {
    case 'text':
      checkText(field, path, report);
      break;
    case 'slug':
      checkSlug(field, path, fields, report);
      break;
    case 'enum':
      checkEnum(field, path, locales, report);
      break;
    case 'date':
      checkDate(field, path, report);
      break;
  }
}

function checkUnique(field: FieldDefinition, path: string, report: Report): void {
  if (field.unique === undefined || field.unique === true) return;

  const scope: readonly string[] = field.unique.scope;
  scope.forEach((entry, index) => {
    if (!UNIQUE_SCOPES.includes(entry)) {
      report(
        `${path}.unique.scope[${index}]`,
        ERROR_CODES.CONFIG_INVALID_UNIQUE_SCOPE,
        `"${entry}" is not a scope. Scopes: ${quoteList(UNIQUE_SCOPES)}.`,
      );
    } else if (scope.indexOf(entry) !== index) {
      report(
        `${path}.unique.scope[${index}]`,
        ERROR_CODES.CONFIG_INVALID_UNIQUE_SCOPE,
        `"${entry}" is listed twice.`,
      );
    }
  });

  if (scope.includes('locale') && field.localized !== true) {
    report(
      `${path}.unique.scope`,
      ERROR_CODES.CONFIG_UNIQUE_SCOPE_NOT_LOCALIZED,
      'The field is not localized, so it has one value and cannot be unique per locale. ' +
        'Use "unique: true", or set "localized: true".',
    );
  }
}

function checkLive(field: FieldDefinition, path: string, report: Report): void {
  // Every field type that exists so far is a scalar. When arrays, groups,
  // blocks and relations arrive, they are refused here as well.
  if (field.live === true && field.localized === true) {
    report(
      `${path}.live`,
      ERROR_CODES.CONFIG_LIVE_FIELD_NOT_ALLOWED,
      'A live field cannot be localized. Only top-level scalar fields with one value can be live.',
    );
  }
}

function checkDefaults(field: FieldDefinition, path: string, report: Report): void {
  // The definition types do not let every field type have these options,
  // but a definition can reach us without having passed the compiler.
  const literal: unknown = 'default' in field ? field.default : undefined;
  const generator: unknown = 'defaultFrom' in field ? field.defaultFrom : undefined;

  if (literal !== undefined && generator !== undefined) {
    report(
      `${path}.defaultFrom`,
      ERROR_CODES.CONFIG_DEFAULT_CONFLICT,
      'A field has either "default", a literal, or "defaultFrom", a generator. Remove one of them.',
    );
  }

  if (generator === undefined) return;
  const generators = DEFAULT_GENERATORS[field.type];
  if (typeof generator !== 'string' || !generators.includes(generator)) {
    report(
      `${path}.defaultFrom`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT_FROM,
      generators.length === 0
        ? `A field of type "${field.type}" has no generated defaults.`
        : `A field of type "${field.type}" can be generated from: ${quoteList(generators)}.`,
    );
  }
}

/**
 * The length of a text, in Unicode code points. JSON Schema and PostgreSQL
 * count the same way, so a limit means the same thing in every layer.
 *
 * `text.length` would count UTF-16 code units, which is 2 for a character
 * outside the Basic Multilingual Plane. A code point is still not what a
 * reader calls a character: a flag emoji is two code points, and a letter
 * with a combining accent can be two as well.
 */
function countCharacters(text: string): number {
  return Array.from(text).length;
}

function isLength(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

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
    try {
      pattern = new RegExp(field.pattern, 'u');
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

function checkSlug(field: SlugField, path: string, fields: FieldDefinitions, report: Report): void {
  const source = Object.hasOwn(fields, field.from) ? fields[field.from] : undefined;
  const textFields = Object.keys(fields).filter((name) => fields[name]?.type === 'text');

  if (source === undefined) {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_UNKNOWN_FIELD,
      `There is no field named "${field.from}". Text fields of this collection: ${quoteList(textFields)}.`,
    );
    return;
  }
  if (source.type !== 'text') {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_SLUG_SOURCE_NOT_TEXT,
      `"${field.from}" is a field of type "${source.type}". A slug is generated from a text field: ${quoteList(textFields)}.`,
    );
    return;
  }
  if (field.localized === true && source.localized !== true) {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_SLUG_SOURCE_NOT_LOCALIZED,
      `The slug is localized but "${field.from}" is not, so every locale would get the same slug. ` +
        `Set "localized: true" on "${field.from}", or remove it from the slug.`,
    );
  }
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

function checkDate(field: DateField, path: string, report: Report): void {
  const limits = [
    ['min', field.min],
    ['max', field.max],
  ] as const;
  for (const [option, value] of limits) {
    if (value !== undefined && !isIsoDate(value)) {
      report(
        `${path}.${option}`,
        ERROR_CODES.CONFIG_INVALID_LIMIT,
        `"${value}" is not a date. A date is written as YYYY-MM-DD.`,
      );
    }
  }

  const { min, max } = field;
  const hasRange = min !== undefined && max !== undefined && isIsoDate(min) && isIsoDate(max);
  if (hasRange && min > max) {
    report(`${path}.min`, ERROR_CODES.CONFIG_MIN_ABOVE_MAX, `min (${min}) is after max (${max}).`);
  }

  const value = field.default;
  if (value === undefined) return;
  if (!isIsoDate(value)) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `"${value}" is not a date. A date is written as YYYY-MM-DD.`,
    );
  } else if (min !== undefined && isIsoDate(min) && value < min) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is before min (${min}).`,
    );
  } else if (max !== undefined && isIsoDate(max) && value > max) {
    report(
      `${path}.default`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The default ${value} is after max (${max}).`,
    );
  }
}
