import type { CollectionDescription, ProjectDescription } from '@skelacms/core';

import {
  type Checks,
  isBoolean,
  isObject,
  isString,
  isText,
  listOf,
  optional,
  passes,
} from './checks.ts';
import { isFieldDescription } from './field-types/description-parts.ts';
import type { Failure, RequestProblem } from './outcome.ts';

// A response is checked before it is returned (plan repository, ADR 0134):
// the SDK does not trust the JSON of a server to be what the types say.
// Each function returns the value, or `undefined` for a shape it does not
// know. None of them throws, and none copies a member it was not asked for.

const isOptional = (value: unknown, is: (value: unknown) => boolean): boolean =>
  value === undefined || is(value);

/** The names of the fields of a constraint over several fields: two to eight (ADR 0157). */
function isFieldNames(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length >= 2 && value.length <= 8 && value.every(isString);
}

/** The most steps of a path to a problem, the longest name of a step and the largest position (plan repository, ADR 0170). */
const MAX_PATH_STEPS = 16;
const MAX_STEP_NAME_LENGTH = 63;
const MAX_STEP_POSITION = 9999;

function isStepName(value: unknown): value is string {
  return isString(value) && value.length >= 1 && value.length <= MAX_STEP_NAME_LENGTH;
}

/**
 * The way from a field to a problem: a name, then names and positions.
 * Read strictly, so that a server that is not ours cannot hand a form a
 * path of any length or a step of any shape.
 */
function isFieldPath(value: unknown): value is readonly [string, ...(string | number)[]] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PATH_STEPS) return false;
  if (!isStepName(value[0])) return false;
  return value.every(
    (step: unknown) =>
      isStepName(step) ||
      (typeof step === 'number' &&
        Number.isInteger(step) &&
        step >= 0 &&
        step <= MAX_STEP_POSITION),
  );
}

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** A document of the working state, in one locale, as the admin API returns it. */
export interface AdminDocument {
  readonly id: string;
  /** What a save and a publish name as the version they are based on. */
  readonly _version: number;
  readonly _createdAt: string;
  readonly _updatedAt: string;
  /** Of a collection with drafts. */
  readonly _status?: 'draft' | 'published' | 'changed';
  /** Of a collection with drafts. */
  readonly _publishedAt?: string | null;
  /** The fields of the collection, by name. What a value is, the description of the field says. */
  readonly [field: string]: unknown;
}

const STATUSES: readonly unknown[] = ['draft', 'published', 'changed'];

export function readDocument(value: unknown): AdminDocument | undefined {
  if (!isObject(value)) return undefined;
  const { id, _version, _createdAt, _updatedAt, _status, _publishedAt } = value;
  if (!isString(id) || !isVersion(_version) || !isString(_createdAt) || !isString(_updatedAt)) {
    return undefined;
  }
  if (_status !== undefined && !STATUSES.includes(_status)) return undefined;
  if (_publishedAt !== undefined && _publishedAt !== null && !isString(_publishedAt)) {
    return undefined;
  }
  return value as AdminDocument;
}

/** One page of a list. */
export interface AdminList {
  readonly documents: readonly AdminDocument[];
  /** What `after` of the next page is. Absent on the last page. */
  readonly nextCursor?: string;
}

export function readList(data: unknown, nextCursor: unknown): AdminList | undefined {
  if (!Array.isArray(data) || !isOptional(nextCursor, isString)) return undefined;
  const documents: AdminDocument[] = [];
  for (const item of data) {
    const document = readDocument(item);
    if (document === undefined) return undefined;
    documents.push(document);
  }
  return { documents, ...(isString(nextCursor) ? { nextCursor } : {}) };
}

export const SORT_RULE_CHECKS = {
  field: isString,
  direction: (value) => value === 'asc' || value === 'desc',
} satisfies Checks<NonNullable<CollectionDescription['defaultSort']>[number]>;

export const LABELS_CHECKS = {
  singular: isText,
  plural: isText,
} satisfies Checks<CollectionDescription['labels']>;

export const COLLECTION_CHECKS = {
  name: isString,
  labels: (value) => passes(LABELS_CHECKS, value),
  drafts: isBoolean,
  delivery: isBoolean,
  titleField: optional(isString),
  defaultSort: optional(listOf((rule) => passes(SORT_RULE_CHECKS, rule))),
  // By the type of each field: the part of the type has its checks (ADR 0146).
  fields: listOf(isFieldDescription),
} satisfies Checks<CollectionDescription>;

export const PROJECT_CHECKS = {
  locales: listOf(isString),
  defaultLocale: isString,
  timeZone: isString,
  collections: listOf((collection) => passes(COLLECTION_CHECKS, collection)),
} satisfies Checks<ProjectDescription>;

export function readDescription(value: unknown): ProjectDescription | undefined {
  if (!isObject(value) || !passes(PROJECT_CHECKS, value)) return undefined;
  // The default locale is one of the locales.
  if (!(value['locales'] as unknown[]).includes(value['defaultLocale'])) return undefined;
  return value as unknown as ProjectDescription;
}

function readProblem(value: unknown): RequestProblem | undefined {
  if (!isObject(value)) return undefined;
  const { field, fieldPath, path, locale, rule, message } = value;
  if (
    !isString(rule) ||
    !isString(message) ||
    !isOptional(field, isString) ||
    !isOptional(fieldPath, isFieldPath) ||
    !isOptional(path, isString) ||
    !isOptional(locale, isString)
  ) {
    return undefined;
  }
  // A path starts at the field the problem names, and is of a write: a
  // problem with a path that says otherwise is none the SDK knows.
  if (isFieldPath(fieldPath) && (fieldPath[0] !== field || path !== undefined)) return undefined;
  // Member by member: a problem carries what is named here and nothing else.
  return {
    ...(isString(field) ? { field } : {}),
    ...(isFieldPath(fieldPath) ? { fieldPath: [fieldPath[0], ...fieldPath.slice(1)] } : {}),
    ...(isString(path) ? { path } : {}),
    ...(isString(locale) ? { locale } : {}),
    rule,
    message,
  };
}

/**
 * The failure a problem of the API is, when its code is a public outcome
 * (ADR 0063) and its details are what that code carries.
 */
export function readFailure(code: string, details: unknown): Failure | undefined {
  const members = isObject(details) ? details : {};
  switch (code) {
    case 'VALIDATION_FAILED': {
      const sent = members['problems'];
      if (!Array.isArray(sent)) return undefined;
      const problems: RequestProblem[] = [];
      for (const item of sent) {
        const problem = readProblem(item);
        if (problem === undefined) return undefined;
        problems.push(problem);
      }
      return { ok: false, code, problems };
    }
    case 'VERSION_CONFLICT': {
      const currentVersion = members['currentVersion'];
      return isVersion(currentVersion) ? { ok: false, code, currentVersion } : undefined;
    }
    case 'NOT_FOUND':
      return { ok: false, code };
    case 'UNIQUE_VIOLATION': {
      const { field, locale, fields } = members;
      if (!isOptional(field, isString) || !isOptional(locale, isString)) return undefined;
      if (!isOptional(fields, isFieldNames)) return undefined;
      // One field or several, never both: a response that names both is none the SDK knows.
      if (fields !== undefined && field !== undefined) return undefined;
      return {
        ok: false,
        code,
        ...(isString(field) ? { field } : {}),
        ...(isString(locale) ? { locale } : {}),
        ...(isFieldNames(fields) ? { fields: [...fields] } : {}),
      };
    }
    default:
      return undefined;
  }
}
