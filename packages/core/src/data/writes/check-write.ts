import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import {
  fieldRules,
  type FieldRules,
  MAX_TEXT_BYTES,
  PATTERN_FLAGS,
  SLUG_PATTERN,
} from '../../schema/field-rules.ts';
import { isIsoDate } from '../../schema/validation/identifiers.ts';

/**
 * What a write accepts (plan repository, ADR 0058, 0059, 0061).
 *
 * This is the one place that decides whether the input of a create or an
 * update is acceptable. It reads nothing and writes nothing. The rules of
 * each field come from one list (`fieldRules`, ADR 0068), which is also
 * what the JSON Schemas of a document are made from.
 *
 * The order of the checks of one value is fixed: the type, the size in
 * bytes, NUL characters and lone surrogates, the length, the options and
 * formats, and the pattern last. A check that fails ends the checks of that
 * value.
 *
 * Security-critical. The rules it keeps:
 * - only writable fields of the definition are accepted, and an unknown key
 *   is a problem, never ignored;
 * - a value has exactly the type of its field, and nothing is converted;
 * - every text has an upper limit in bytes, checked before anything else
 *   looks at the text;
 * - a pattern runs last, and only on a value that passed the length check;
 * - a problem names the field, the locale and the rule, never the value.
 */

export { MAX_TEXT_BYTES };

const SLUG_FORMAT = new RegExp(SLUG_PATTERN);

/** Keys that change an object instead of naming a field. */
const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

/** How much of a key that a client wrote is repeated in a problem. */
const MAX_KEY_LENGTH_IN_A_PROBLEM = 64;

export type WriteRule =
  /** The input is not a plain object. */
  | 'notAnObject'
  /** `__proto__`, `constructor` or `prototype` as a key. */
  | 'forbiddenKey'
  /** A key that is not a field of the collection. System fields are among them. */
  | 'unknownField'
  /** A field that only hooks and the system set. */
  | 'readOnly'
  /** A value of another type than the field's. */
  | 'type'
  /** A string that is not text: a NUL character, or half of a surrogate pair. */
  | 'invalidText'
  /** A text above the limit in bytes. */
  | 'tooLarge'
  | 'required'
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  /** Not one of the options of an enum. */
  | 'option'
  /** Not the format of the field: a slug, a date. */
  | 'format'
  | 'min'
  | 'max'
  /** The locale of the write is not a locale of the project. */
  | 'locale'
  /** An update did not say which version it was based on, or what it said is no version. */
  | 'version'
  /** A value that the system generates could not be generated from what was sent. */
  | 'generated';

export interface WriteProblem {
  /** The name of the field, or the key that was sent, shortened and without control characters. */
  readonly field: string;
  /** The locale the problem is in, when the field is localized. */
  readonly locale?: string;
  readonly rule: WriteRule;
  /** For people. It never repeats the value that was sent. */
  readonly message: string;
}

export interface WriteToCheck {
  readonly collection: CollectionDefinition;
  readonly operation: 'create' | 'update';
  /** The locale the write addresses. */
  readonly locale: string;
  /** The locale in which `required: 'always'` holds for localized fields. */
  readonly defaultLocale: string;
  /** What the caller sent. Nothing about it is trusted. */
  readonly input: unknown;
}

/** A value as it will be stored. `null` clears the field. */
export type WriteValue = string | null;

export type CheckedWrite =
  | {
      readonly ok: true;
      /**
       * The fields to write, by name. A field that is absent is left as it
       * is. On a create, literal defaults are already filled in.
       */
      readonly values: ReadonlyMap<string, WriteValue>;
    }
  | { readonly ok: false; readonly problems: readonly WriteProblem[] };

/** Checks the input of a write. Reports every problem, not only the first. */
export function checkWrite(write: WriteToCheck): CheckedWrite {
  const { collection, input } = write;
  const problems: WriteProblem[] = [];

  if (!isPlainObject(input)) {
    return {
      ok: false,
      problems: [
        {
          field: '',
          rule: 'notAnObject',
          message: 'A document is written as an object of fields.',
        },
      ],
    };
  }

  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.includes(key)) {
      problems.push({
        field: key,
        rule: 'forbiddenKey',
        message: `"${key}" is never accepted as a key.`,
      });
    } else if (!Object.hasOwn(collection.fields, key)) {
      const shown = shownKey(key);
      problems.push({
        field: shown,
        rule: 'unknownField',
        message: `"${shown}" is not a field of "${collection.name}" that can be written.`,
      });
    }
  }
  if (Object.getOwnPropertySymbols(input).length > 0) {
    problems.push({
      field: '',
      rule: 'unknownField',
      message: 'A key of a document is a string.',
    });
  }

  const values = new Map<string, WriteValue>();
  for (const [name, field] of Object.entries(collection.fields)) {
    // Before anything is read: a definition that cannot be checked fails
    // here whatever was sent, and not only when its field is written.
    const rules = fieldRules(field);
    const sent = Object.hasOwn(input, name);
    const problem = (rule: WriteRule, message: string, locale = write.locale): void => {
      problems.push({
        field: name,
        ...(field.localized === true ? { locale } : {}),
        rule,
        message,
      });
    };

    if (sent && field.readOnly === true) {
      problem('readOnly', `"${name}" is set by the system and cannot be written.`);
      continue;
    }

    let value: WriteValue | undefined;
    if (sent) {
      const raw: unknown = input[name];
      if (raw === null) {
        value = null;
      } else if (typeof raw !== 'string') {
        // Nothing is converted: a number or an object would otherwise be
        // turned into text by the database driver, without a word.
        problem('type', `"${name}" takes a string or null.`);
        continue;
      } else {
        const found = checkValue(name, rules, raw);
        if (found !== undefined) {
          problem(found.rule, found.message);
          continue;
        }
        value = raw;
      }
    } else if (write.operation === 'create' && 'default' in field) {
      value = field.default;
    }

    const required = checkRequired(write, name, field, value);
    if (required !== undefined) {
      problem('required', required.message, required.locale);
      continue;
    }
    if (value !== undefined) values.set(name, value);
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

/** The error a refused write fails with. Its details hold the problems, and no value. */
export function writeRefused(
  collection: CollectionDefinition,
  problems: readonly WriteProblem[],
): CmsError {
  return new CmsError(
    ERROR_CODES.VALIDATION_FAILED,
    `A document of "${collection.name}" was not saved: ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} with what was sent.`,
    { details: { collection: collection.name, problems } },
  );
}

/**
 * Whether a field must have a value when the document is saved, as opposed
 * to when it is published.
 */
function requiredOnSave(collection: CollectionDefinition, field: FieldDefinition): boolean {
  return field.required === 'always' || (field.required === true && !collection.drafts);
}

function checkRequired(
  write: WriteToCheck,
  name: string,
  field: FieldDefinition,
  value: WriteValue | undefined,
): { message: string; locale: string } | undefined {
  if (!requiredOnSave(write.collection, field)) return undefined;

  // A localized field is required in the default locale (ADR 0059).
  if (field.localized === true && write.locale !== write.defaultLocale) {
    if (write.operation === 'update') return undefined;
    return {
      locale: write.defaultLocale,
      message:
        `"${name}" is required in the default locale, "${write.defaultLocale}". ` +
        'A document is created in the default locale first.',
    };
  }

  // An empty string is not a value. A generated default is filled in later
  // by the operation, so the field will not be empty.
  const empty = value === null || value === '';
  const missing =
    write.operation === 'create'
      ? empty || (value === undefined && !('defaultFrom' in field))
      : empty;
  return missing ? { locale: write.locale, message: `"${name}" is required.` } : undefined;
}

interface Found {
  readonly rule: WriteRule;
  readonly message: string;
}

function checkValue(name: string, rules: FieldRules, value: string): Found | undefined {
  // The size comes first: nothing below may look at a text of any size.
  // A UTF-16 code unit is at least one byte in UTF-8, so a longer string
  // is too large without being measured.
  if (value.length > MAX_TEXT_BYTES || Buffer.byteLength(value, 'utf8') > MAX_TEXT_BYTES) {
    return { rule: 'tooLarge', message: `"${name}" is larger than ${MAX_TEXT_BYTES} bytes.` };
  }
  // PostgreSQL cannot store a NUL character, and half of a surrogate pair is not text.
  if (value.includes('\0') || !value.isWellFormed()) {
    return { rule: 'invalidText', message: `"${name}" contains a character that is not text.` };
  }

  switch (rules.kind) {
    case 'text':
    case 'slug': {
      const length = lengthOf(value);
      if (rules.maxLength !== undefined && length > rules.maxLength) {
        return {
          rule: 'maxLength',
          message: `"${name}" is longer than ${rules.maxLength} characters.`,
        };
      }
      if (rules.kind === 'slug') {
        // A slug that was sent is checked and never adjusted (ADR 0064).
        // An empty string is refused as well: the generator runs before
        // this check, so an empty slug here is one nothing will fill in.
        // The pattern is ours and linear.
        return SLUG_FORMAT.test(value)
          ? undefined
          : {
              rule: 'format',
              message: `"${name}" is a slug: lowercase letters a to z and digits, in groups joined by single hyphens.`,
            };
      }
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
    }
    case 'enum':
      return rules.options.includes(value)
        ? undefined
        : { rule: 'option', message: `"${name}" is not one of the options of the field.` };
    case 'date':
      if (!isIsoDate(value)) {
        return { rule: 'format', message: `"${name}" is a date, written as YYYY-MM-DD.` };
      }
      if (rules.min !== undefined && value < rules.min) {
        return { rule: 'min', message: `"${name}" is before ${rules.min}.` };
      }
      if (rules.max !== undefined && value > rules.max) {
        return { rule: 'max', message: `"${name}" is after ${rules.max}.` };
      }
      return undefined;
  }
}

/** Counted in code points, as the config validator and PostgreSQL count. */
function lengthOf(value: string): number {
  return Array.from(value).length;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * A key as a problem may show it. The client wrote it, so it is cut short
 * and its control characters are removed before it reaches a message, a log
 * or an admin screen.
 */
function shownKey(key: string): string {
  const cut = Array.from(key.slice(0, MAX_KEY_LENGTH_IN_A_PROBLEM * 2))
    .slice(0, MAX_KEY_LENGTH_IN_A_PROBLEM)
    .join('');
  return cut.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
}
