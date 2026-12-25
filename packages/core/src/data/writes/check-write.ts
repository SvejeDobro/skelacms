import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinition } from '../../schema/field-definition.ts';
import { MAX_TEXT_BYTES } from '../../schema/field-rules.ts';
import { fieldRules } from '../../schema/writable-fields.ts';
import type { ListOf } from '../field-types/data-part.ts';
import { withDataPart } from '../field-types/data-parts.ts';
import { FORBIDDEN_KEYS, isPlainObject, shownKey } from '../shown-key.ts';
import {
  type FieldValue,
  hasKind,
  type JsonValue,
  KIND_IN_WORDS,
  MAX_LIST_ITEMS,
  type ObjectValue,
  type ValueByKind,
  type ValueKind,
} from '../value-kind.ts';
import type { Found, WriteRule } from './write-rule.ts';

/**
 * What a write accepts (plan repository, ADR 0058, 0059, 0061).
 *
 * This is the one place that decides whether the input of a create or an
 * update is acceptable. It reads nothing and writes nothing. What an
 * update cannot know from its input, that the row it leaves has a value
 * for every field that is required on a save, `requiredOnRow` below says
 * from the row (ADR 0191); the update reads it. The rules of
 * each field come from one list (`fieldRules`, ADR 0068), which is also
 * what the JSON Schemas of a document are made from.
 *
 * The order of the checks of one value is fixed (ADR 0061, 0154): the kind
 * of the value; for a text the size in bytes, then NUL characters and lone
 * surrogates; then the part of the field type, with lengths, ranges,
 * options and formats, and a pattern last. A check that fails ends the
 * checks of that value.
 *
 * For a field whose value is a list (ADR 0180): that it is a list; an
 * empty one is no value; its count, against the number the part of the
 * type names, before any element is read; each element by its kind, as
 * above; then the part of the type, with a list whose elements are all of
 * their kind. A problem of an element is at its position.
 *
 * Security-critical. The rules it keeps:
 * - only writable fields of the definition are accepted, and an unknown key
 *   is a problem, never ignored;
 * - a value has exactly the kind and the type of its field, and nothing is
 *   converted: the string "5" is no number;
 * - every text has an upper limit in bytes, checked before anything else
 *   looks at the text;
 * - a pattern runs last, and only on a value that passed the length check;
 * - a problem names the field, the locale and the rule, never the value;
 *   its path holds names of the definition only.
 */

export { MAX_TEXT_BYTES };

/**
 * The way from a field to the place of a problem (plan repository, ADR
 * 0170): the name of the field, then names of members and positions in a
 * list, counted from zero. Every step is a name the definition has or a
 * position: **never a key a client wrote.**
 */
export type FieldPath = readonly [string, ...(string | number)[]];

export interface WriteProblem {
  /** The name of the field, or the key that was sent, shortened and without control characters. */
  readonly field: string;
  /**
   * Where the problem is, when it is at a field of the collection or in
   * the value of one. Its first step is `field`. A problem that is at no
   * field (the document itself, a key that is no field, the version) has
   * none: its `field` may be a key a client wrote, and a path never is.
   */
  readonly fieldPath?: FieldPath;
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

/** A value as it will be stored, of the kind of its field. `null` clears the field. */
export type WriteValue = FieldValue | null;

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
    fieldRules(field);
    const sent = Object.hasOwn(input, name);
    const problem = (rule: WriteRule, message: string, locale = write.locale): void => {
      problems.push({
        field: name,
        fieldPath: [name],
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
      if (
        raw === null ||
        (raw === '' && withDataPart(field, (part) => part.emptyStringIsNoValue)) ||
        isEmptyList(field, raw)
      ) {
        // An empty text is no value (ADR 0097): it is stored as null, and
        // clears as null does. Only the empty string; nothing is trimmed.
        // So is the empty list of a field that holds a list (ADR 0180).
        value = null;
      } else {
        const result = checkValue(name, field, raw);
        if ('found' in result) {
          const where = field.localized === true ? { locale: write.locale } : {};
          for (const found of result.found) problems.push(problemAt(name, found, where));
          continue;
        }
        value = result.value;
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

/**
 * The problem of a value of a field, from what a check of it found: at the
 * field, or at the place in the value the check named (ADR 0170).
 */
export function problemAt(
  name: string,
  found: Found,
  where: { readonly locale?: string } = {},
): WriteProblem {
  const { at = [], rule, message } = found;
  return { field: name, fieldPath: [name, ...at], ...where, rule, message };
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
    // What an update in another locale sent says nothing of the default
    // one: that is asked on the row it leaves (`requiredOnRow`, ADR 0191).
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

/** Whether a collection has a localized field that must have a value when the document is saved. */
export function hasRequiredLocalizedField(collection: CollectionDefinition): boolean {
  return Object.values(collection.fields).some(
    (field) => field.localized === true && requiredOnSave(collection, field),
  );
}

/** The row an update left, for the check of `required` (plan repository, ADR 0191). */
export interface RowLeft {
  readonly collection: CollectionDefinition;
  /** The locale the update wrote. */
  readonly locale: string;
  readonly defaultLocale: string;
  /**
   * The value of every field as the document holds it after the update: a
   * field of the main table from its row, a localized field from the row
   * of the **default** locale.
   */
  readonly values: Readonly<Record<string, FieldValue | null>>;
  /** The names of the fields the update wrote, after the hooks. */
  readonly written: ReadonlySet<string>;
}

/**
 * The fields that must have a value when the document is saved and have
 * none in the row an update left (plan repository, ADR 0191).
 *
 * The check of a write sees what was sent. This one sees the row, so a
 * field that was not sent and was empty before is found too: a row written
 * before `required` was turned on, or before the default locale changed.
 *
 * Only that a value is there is asked. No other rule of the field is
 * applied to a value that was not sent. A localized field is asked for in
 * the default locale, whichever locale the update wrote (ADR 0059).
 *
 * The problem is the one a field that is sent empty gets: the rule
 * `required`, at the field, with the default locale for a localized one.
 * Its message says that the document lacks the value, and whether the
 * update sent it.
 */
export function requiredOnRow(row: RowLeft): WriteProblem[] {
  const problems: WriteProblem[] = [];
  for (const [name, field] of Object.entries(row.collection.fields)) {
    if (!requiredOnSave(row.collection, field)) continue;
    const value = row.values[name];
    if (value !== null && value !== undefined) continue;

    const localized = field.localized === true;
    const lacks = localized
      ? `"${name}" is required in the default locale, "${row.defaultLocale}", and the document has no value for it there.`
      : `"${name}" is required, and the document has no value for it.`;
    const because =
      localized && row.locale !== row.defaultLocale
        ? `This update wrote the locale "${row.locale}": save a value in "${row.defaultLocale}" first.`
        : row.written.has(name)
          ? 'This update leaves it empty.'
          : 'This update did not send one.';
    problems.push({
      field: name,
      fieldPath: [name],
      ...(localized ? { locale: row.defaultLocale } : {}),
      rule: 'required',
      message: `${lacks} ${because}`,
    });
  }
  return problems;
}

/**
 * The error an update fails with when the row it left lacks a required
 * value (plan repository, ADR 0191). The code and the details are those of
 * a refused write; only the sentence differs, since nothing that was sent
 * need be at fault.
 */
export function rowRefused(
  collection: CollectionDefinition,
  problems: readonly WriteProblem[],
): CmsError {
  return new CmsError(
    ERROR_CODES.VALIDATION_FAILED,
    `A document of "${collection.name}" was not saved: it would be left without ${problems.length} required ${problems.length === 1 ? 'value' : 'values'}.`,
    { details: { collection: collection.name, problems } },
  );
}

/**
 * Checks a value that is already stored against the rules of its field as
 * they are now: the same rules, in the same order, as for a value that is
 * being written. Publishing uses it (plan repository, ADR 0086).
 */
export function checkStored(
  name: string,
  field: FieldDefinition,
  value: FieldValue,
): readonly Found[] {
  // What a row holds has the kind of its field, or the program is at fault:
  // that is no problem of the document, and is not reported as one.
  if (!hasKind(kindOfValue(field), value)) {
    throw new TypeError('The database returned a value of another kind than its field has.');
  }
  const result = checkValue(name, field, value);
  return 'found' in result ? result.found : [];
}

/**
 * The kind of a value of a field: of its type, or `list` for a field that
 * holds a list of values of that kind (ADR 0180).
 */
export function kindOfValue(field: FieldDefinition): ValueKind {
  return withDataPart<ValueKind>(field, (part, one) =>
    part.listOf(one) === undefined ? part.kind : 'list',
  );
}

/** Whether a value is the empty list of a field that holds a list: no value (ADR 0180). */
function isEmptyList(field: FieldDefinition, raw: unknown): boolean {
  return hasKind('list', raw) && raw.length === 0 && kindOfValue(field) === 'list';
}

/** What a check of a value gives: what is wrong with it, or the value with the kind of its field. */
type CheckedValue = { readonly found: readonly Found[] } | { readonly value: FieldValue };

/**
 * One value against its field, in the fixed order. `raw` is what was sent:
 * nothing about it is known. What comes back is the problem, or the value
 * with the kind of the field.
 */
function checkValue(name: string, field: FieldDefinition, raw: unknown): CheckedValue {
  return withDataPart<CheckedValue>(field, (part, one) => {
    const list = part.listOf(one);
    if (list !== undefined) return checkList(name, part.kind, list, raw);
    const found = ((): Found | undefined => {
      // The kind first. Nothing is converted: a value of another kind would
      // otherwise be turned into the type of the column by the database
      // driver, without a word.
      if (!hasKind(part.kind, raw)) {
        return { rule: 'type', message: `"${name}" takes ${KIND_IN_WORDS[part.kind]} or null.` };
      }
      if (hasKind('text', raw)) {
        const wrong = checkText(name, raw);
        if (wrong !== undefined) return wrong;
      }
      if ((hasKind('object', raw) || hasKind('json', raw)) && holdsForbiddenKey(raw)) {
        return { rule: 'forbiddenKey', message: `"${name}" holds a key that is never accepted.` };
      }
      return part.checkWrite(name, one, raw);
    })();
    if (found !== undefined) return { found: [found] };
    // Narrowed above: without a problem the value is of the kind.
    if (!hasKind(part.kind, raw))
      throw new TypeError('A checked value is of the kind of its field.');
    return { value: raw };
  });
}

/**
 * A value of a field that holds a list (plan repository, ADR 0180), in
 * the fixed order: that it is a list; its count, before any element is
 * read; each element by its kind; then the part of the type. The empty
 * list never comes here: it is no value.
 *
 * What comes back on success is a list of its own, never the one that was
 * sent: nothing a caller still holds is what gets bound.
 */
function checkList<Kind extends ValueKind>(
  name: string,
  kind: Kind,
  list: ListOf<ValueByKind[Kind]>,
  raw: unknown,
): CheckedValue {
  if (list.most > MAX_LIST_ITEMS) {
    throw new TypeError(`No list holds more than ${MAX_LIST_ITEMS} elements.`);
  }
  if (kind !== 'text' && kind !== 'number' && kind !== 'boolean') {
    throw new TypeError('The elements of a list are of a kind a column holds.');
  }
  if (!hasKind('list', raw)) {
    return { found: [{ rule: 'type', message: `"${name}" takes a list or null.` }] };
  }
  if (raw.length > list.most) {
    return {
      found: [
        {
          rule: 'maxItems',
          message: `"${name}" takes at most ${list.most} ${list.most === 1 ? 'element' : 'elements'}.`,
        },
      ],
    };
  }
  const found: Found[] = [];
  const elements: ValueByKind[Kind][] = [];
  // By position and not by what the list holds: a list from a hook may
  // have places with nothing in them, and each is a place of another kind.
  for (let position = 0; position < raw.length; position += 1) {
    const element: unknown = raw[position];
    if (!hasKind(kind, element)) {
      found.push({
        rule: 'type',
        at: [position],
        message: `Element ${position} of "${name}" is not ${KIND_IN_WORDS[kind]}.`,
      });
      continue;
    }
    const wrong = hasKind('text', element)
      ? checkText(`Element ${position} of ${name}`, element)
      : undefined;
    if (wrong !== undefined) found.push({ ...wrong, at: [position] });
    else elements.push(element);
  }
  if (found.length > 0) return { found };
  const refused = list.checkWrite(name, elements);
  return refused.length > 0 ? { found: refused } : { value: elements };
}

/**
 * Whether a value that is an object holds `__proto__`, `constructor` or
 * `prototype` as a key, at any depth (ADR 0170, 0174). The parser of a request
 * refuses the first of them already; this does not lean on it, since a
 * hook or a script calls the data layer with no parser in front.
 *
 * Without recursion: what a caller sent may be nested as deep as its size
 * allows, and the depth of a value must not be the depth of the stack.
 *
 * **Every object is read once.** A value from a hook may hold itself, or
 * hold one object in many places: without the set of what was seen the
 * walk would not end for the first, and would take the product of the
 * repeats for the second. Only objects are put on the stack, by the
 * places a list has and not by its length, so a list of a billion empty
 * places costs nothing.
 */
function holdsForbiddenKey(value: ObjectValue | JsonValue): boolean {
  const seen = new WeakSet<object>();
  const pending: object[] = [value];
  // By the length, not by what is taken.
  while (pending.length > 0) {
    const next = pending.pop();
    if (next === undefined || seen.has(next)) continue;
    seen.add(next);
    const isList = Array.isArray(next);
    for (const key of Object.keys(next)) {
      // The places of a list are no keys a client named.
      if (!isList && FORBIDDEN_KEYS.includes(key)) return true;
      const inside: unknown = (next as Record<string, unknown>)[key];
      if (typeof inside === 'object' && inside !== null) pending.push(inside);
    }
  }
  return false;
}

/** What every text is held to before the part of its type sees it. */
function checkText(name: string, value: string): Found | undefined {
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
  return undefined;
}
