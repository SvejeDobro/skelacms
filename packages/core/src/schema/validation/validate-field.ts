import { ERROR_CODES, type ErrorCode } from '../../errors/error-codes.ts';
import type {
  DateField,
  EnumField,
  FieldDefinition,
  LocalizedText,
  SlugField,
  TextField,
} from '../field-definition.ts';
import {
  MAX_ENUM_VALUE_LENGTH,
  MAX_LENGTH_WITH_PATTERN,
  MAX_SLUG_LENGTH,
  PATTERN_FLAGS,
} from '../field-rules.ts';
import { isIsoDate } from './identifiers.ts';
import { quoteList } from './quote-list.ts';

/** Reports one problem. The caller knows the collection; the path is relative to it. */
export type Report = (path: string, code: ErrorCode, message: string) => void;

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

/** The fields of a collection that passed the shape check, by name. */
export type CheckedFields = ReadonlyMap<string, FieldDefinition>;

/**
 * Checks the rules of one field: the options every type shares, then those
 * of its type. The field has passed the shape check. Its `id` and its name
 * are checked by the caller, which sees all collections.
 *
 * @param fields     the well-formed fields of the collection
 * @param fieldNames the names of all its fields, well formed or not
 */
export function validateField(
  name: string,
  field: FieldDefinition,
  fields: CheckedFields,
  fieldNames: readonly string[],
  locales: readonly string[],
  report: Report,
): void {
  const path = `fields.${name}`;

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
      checkSlug(field, path, fields, fieldNames, report);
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

  const scope = field.unique.scope;
  scope.forEach((entry, index) => {
    if (scope.indexOf(entry) !== index) {
      report(
        `${path}.unique.scope[${index}]`,
        ERROR_CODES.CONFIG_DUPLICATE_UNIQUE_SCOPE,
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
  // Which field types have which of the two options is a matter of shape.
  // That they exclude each other is a rule.
  if ('default' in field && 'defaultFrom' in field) {
    report(
      `${path}.defaultFrom`,
      ERROR_CODES.CONFIG_DEFAULT_CONFLICT,
      'A field has either "default", a literal, or "defaultFrom", a generator. Remove one of them.',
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
    if (maxLength === undefined) {
      report(
        `${path}.pattern`,
        ERROR_CODES.CONFIG_PATTERN_WITHOUT_MAX_LENGTH,
        `A field with a pattern needs a maxLength, of at most ${MAX_LENGTH_WITH_PATTERN}: ` +
          'the length of a value is the only limit on how long a pattern can run.',
      );
    } else if (isLength(maxLength) && maxLength > MAX_LENGTH_WITH_PATTERN) {
      report(
        `${path}.maxLength`,
        ERROR_CODES.CONFIG_PATTERN_WITHOUT_MAX_LENGTH,
        `A field with a pattern has a maxLength of at most ${MAX_LENGTH_WITH_PATTERN}. Got ${maxLength}.`,
      );
    }
    try {
      pattern = new RegExp(field.pattern, PATTERN_FLAGS);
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

function checkSlug(
  field: SlugField,
  path: string,
  fields: CheckedFields,
  fieldNames: readonly string[],
  report: Report,
): void {
  const textFields = fieldNames.filter((name) => fields.get(name)?.type === 'text');

  // Every slug has a limit; a definition may lower it and not raise it (ADR 0071).
  const { maxLength } = field;
  if (
    maxLength !== undefined &&
    (!isLength(maxLength) || maxLength < 1 || maxLength > MAX_SLUG_LENGTH)
  ) {
    report(
      `${path}.maxLength`,
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `The maxLength of a slug is a whole number from 1 to ${MAX_SLUG_LENGTH}; without one a slug has ${MAX_SLUG_LENGTH}. Got ${maxLength}.`,
    );
  }

  if (!fieldNames.includes(field.from)) {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_UNKNOWN_FIELD,
      `There is no field named "${field.from}". Text fields of this collection: ${quoteList(textFields)}.`,
    );
    return;
  }

  const source = fields.get(field.from);
  // The source exists but is malformed. That is reported where it is wrong.
  if (source === undefined) return;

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
  // Nothing public is derived from a private field (ADR 0074).
  if (source.private === true && field.private !== true) {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_PRIVATE_SLUG_SOURCE,
      `"${field.from}" is private, and a slug generated from it would publish what it holds. ` +
        `Generate the slug from a field that is not private, or set "private: true" on the slug.`,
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
