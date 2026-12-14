import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../collection-definition.ts';
import type { FieldDefinition, FieldType } from '../field-definition.ts';
import { closestMatch } from './closest-match.ts';
import { CollectionShellSchema } from './definition-schema.ts';
import { VALIDATION_PARTS } from './field-types/validation-parts.ts';
import { quoteList } from './quote-list.ts';
import type { Report } from './field-types/validation-part.ts';

// The shape check: is the definition built the way the types say? It runs
// before the rules, which can then rely on the shape and never throw on a
// definition that came from plain JavaScript.
//
// Ajv compiles each schema into a function at run time (with `new Function`).
// That is fine on the server and the development server. It would fail in a
// browser under a strict Content Security Policy, which is one reason why
// the boundary rules keep this folder out of the admin. If startup time ever
// matters, Ajv's standalone mode can compile the validators at build time.

const ajv = new Ajv({ allErrors: true, verbose: true, strict: true });

const validateShell = ajv.compile(CollectionShellSchema);

const FIELD_TYPES = Object.keys(VALIDATION_PARTS);
// A Map, because it is looked up with a value from the definition.
const fieldValidators = new Map<string, ValidateFunction>(
  Object.entries(VALIDATION_PARTS).map(([type, part]) => [type, ajv.compile(part.schema)]),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Turns "/defaultSort/0/field" into "defaultSort[0].field". */
function toPath(prefix: string, pointer: string): string {
  let path = prefix;
  for (const rawSegment of pointer.split('/').slice(1)) {
    const segment = rawSegment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (/^\d+$/.test(segment)) {
      path += `[${segment}]`;
    } else {
      path += path === '' ? segment : `.${segment}`;
    }
  }
  return path;
}

function describe(value: unknown): string {
  // JSON.stringify returns undefined for a function or a symbol.
  const json = JSON.stringify(value) as string | undefined;
  if (json === undefined) return typeof value;
  return json.length > 60 ? `${json.slice(0, 57)}...` : json;
}

function descriptionOf(schema: unknown): string | undefined {
  return isRecord(schema) && typeof schema['description'] === 'string'
    ? schema['description']
    : undefined;
}

/**
 * Turns the errors of one validation into problems.
 *
 * @param prefix path of the validated value inside the collection
 * @param what   what was validated, for messages: "a collection", "a text field"
 */
function reportErrors(
  errors: readonly ErrorObject[],
  prefix: string,
  what: string,
  report: Report,
): void {
  // A value that fits no alternative of a union produces one error per
  // alternative and one for the union. Only the last one is useful.
  const unions = errors
    .filter((error) => error.keyword === 'anyOf')
    .map((error) => `${error.schemaPath}/`);
  const reported = new Set<string>();

  for (const error of errors) {
    if (unions.some((union) => error.schemaPath.startsWith(union))) continue;

    if (error.keyword === 'additionalProperties') {
      const option = String(error.params['additionalProperty']);
      const owner = error.instancePath === '' ? what : `"${toPath(prefix, error.instancePath)}"`;
      const known =
        isRecord(error.parentSchema) && isRecord(error.parentSchema['properties'])
          ? Object.keys(error.parentSchema['properties'])
          : [];
      const suggestion = closestMatch(option, known);
      report(
        toPath(prefix, `${error.instancePath}/${option}`),
        ERROR_CODES.CONFIG_UNKNOWN_OPTION,
        `"${option}" is not an option of ${owner}.` +
          (suggestion === undefined ? '' : ` Did you mean "${suggestion}"?`) +
          ` Options: ${quoteList(known)}.`,
      );
      continue;
    }

    if (error.keyword === 'required') {
      const option = String(error.params['missingProperty']);
      report(
        toPath(prefix, `${error.instancePath}/${option}`),
        ERROR_CODES.CONFIG_MISSING_OPTION,
        `"${option}" is missing. It must be ${descriptionOf(readProperty(error.parentSchema, option)) ?? 'set'}.`,
      );
      continue;
    }

    // One message per option, however many keywords it failed.
    const path = toPath(prefix, error.instancePath);
    if (reported.has(path)) continue;
    reported.add(path);
    const expected = descriptionOf(error.parentSchema);
    report(
      path,
      ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
      expected === undefined
        ? `The value ${describe(error.data)} is not valid here: it ${error.message ?? 'has the wrong shape'}.`
        : `Must be ${expected}. Got ${describe(error.data)}.`,
    );
  }
}

function readProperty(schema: unknown, name: string): unknown {
  if (!isRecord(schema) || !isRecord(schema['properties'])) return undefined;
  return Object.hasOwn(schema['properties'], name) ? schema['properties'][name] : undefined;
}

/** What the rules may rely on after the shape check. */
export interface CheckedCollection {
  readonly collection: CollectionDefinition;
  /** The fields whose own shape is right. Rules skip the others. */
  readonly fields: ReadonlyMap<string, FieldDefinition>;
}

/**
 * Checks the shape of one collection definition.
 *
 * Returns the collection when its own options are well formed, with the
 * fields that are well formed too. Returns `undefined` when the collection
 * cannot be checked further. Every problem is reported either way.
 */
export function checkShape(input: unknown, report: Report): CheckedCollection | undefined {
  if (!isRecord(input)) {
    report(
      '',
      ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
      `A collection must be an object made with defineCollection. Got ${describe(input)}.`,
    );
    return undefined;
  }

  const shellIsValid = validateShell(input);
  if (!shellIsValid) {
    reportErrors(validateShell.errors ?? [], '', 'a collection', report);
  }

  const fields = new Map<string, FieldDefinition>();
  if (isRecord(input['fields'])) {
    for (const [name, field] of Object.entries(input['fields'])) {
      if (checkFieldShape(name, field, report)) {
        fields.set(name, field);
      }
    }
  }

  // The casts below are what this function exists to justify: the value has
  // just been checked against a schema whose type equals the definition type.
  return shellIsValid
    ? { collection: input as unknown as CollectionDefinition, fields }
    : undefined;
}

function checkFieldShape(name: string, field: unknown, report: Report): field is FieldDefinition {
  const path = `fields.${name}`;

  if (!isRecord(field)) {
    report(
      path,
      ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
      `A field must be an object such as { id, type }. Got ${describe(field)}.`,
    );
    return false;
  }

  const type = field['type'];
  const validate = typeof type === 'string' ? fieldValidators.get(type) : undefined;
  if (validate === undefined) {
    report(
      `${path}.type`,
      type === undefined
        ? ERROR_CODES.CONFIG_MISSING_OPTION
        : ERROR_CODES.CONFIG_UNKNOWN_FIELD_TYPE,
      type === undefined
        ? `"type" is missing. Field types: ${quoteList(FIELD_TYPES)}.`
        : `${describe(type)} is not a field type. Field types: ${quoteList(FIELD_TYPES)}.`,
    );
    return false;
  }

  if (validate(field)) return true;
  reportErrors(validate.errors ?? [], path, `a field of type "${type as FieldType}"`, report);
  return false;
}
