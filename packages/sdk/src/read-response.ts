import type {
  CollectionDescription,
  FieldDescription,
  FieldType,
  OptionDescription,
  ProjectDescription,
} from '@skelacms/core';

import type { Failure, RequestProblem } from './outcome.ts';

// A response is checked before it is returned (plan repository, ADR 0134):
// the SDK does not trust the JSON of a server to be what the types say.
// Each function returns the value, or `undefined` for a shape it does not
// know. None of them throws, and none copies a member it was not asked for.

type Json = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isOptional = (value: unknown, is: (value: unknown) => boolean): boolean =>
  value === undefined || is(value);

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

function isText(value: unknown): value is Readonly<Record<string, string>> {
  return isObject(value) && Object.values(value).every(isString);
}

// Every type of a field, so that a type the core adds does not compile here until it is known.
const FIELD_TYPES: Readonly<Record<FieldType, true>> = {
  text: true,
  slug: true,
  enum: true,
  date: true,
};

function isFieldType(value: unknown): value is FieldType {
  return isString(value) && Object.hasOwn(FIELD_TYPES, value);
}

function isLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * One check for every member of a type of the core, and for no other.
 *
 * **The keys are exactly the keys of the type.** A member that the core
 * adds to a description does not compile here until it has a check, and a
 * check for a member the core removed does not compile either. So this
 * file cannot fall behind the description it reads.
 */
export type Checks<Described> = {
  readonly [Member in keyof Required<Described>]: (value: unknown) => boolean;
};

/** Whether every member of a value passes its check. A member that is not on the list is not looked at. */
function passes<Described>(checks: Checks<Described>, value: unknown): boolean {
  if (!isObject(value)) return false;
  const entries = Object.entries<(member: unknown) => boolean>(checks);
  return entries.every(([member, check]) => check(value[member]));
}

const optional =
  (is: (value: unknown) => boolean) =>
  (value: unknown): boolean =>
    value === undefined || is(value);

const listOf =
  (is: (value: unknown) => boolean) =>
  (value: unknown): boolean =>
    Array.isArray(value) && value.every(is);

export const OPTION_CHECKS = {
  value: isString,
  label: optional(isText),
} satisfies Checks<OptionDescription>;

export const FIELD_CHECKS = {
  name: isString,
  type: isFieldType,
  label: optional(isText),
  required: (value) => isBoolean(value) || value === 'always',
  localized: isBoolean,
  private: isBoolean,
  multiline: optional(isBoolean),
  maxLength: optional(isLength),
  options: optional(listOf((option) => passes<OptionDescription>(OPTION_CHECKS, option))),
  from: optional(isString),
  filterable: isBoolean,
  sortable: isBoolean,
} satisfies Checks<FieldDescription>;

function isField(value: unknown): boolean {
  if (!isObject(value) || !passes<FieldDescription>(FIELD_CHECKS, value)) return false;
  // An enum without options, or a slug without a source, is no field a form can show.
  if (value['type'] === 'enum' && value['options'] === undefined) return false;
  if (value['type'] === 'slug' && value['from'] === undefined) return false;
  return true;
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
  labels: (value) => passes<CollectionDescription['labels']>(LABELS_CHECKS, value),
  drafts: isBoolean,
  titleField: optional(isString),
  defaultSort: optional(listOf((rule) => passes(SORT_RULE_CHECKS, rule))),
  fields: listOf(isField),
} satisfies Checks<CollectionDescription>;

export const PROJECT_CHECKS = {
  locales: listOf(isString),
  defaultLocale: isString,
  collections: listOf((collection) => passes<CollectionDescription>(COLLECTION_CHECKS, collection)),
} satisfies Checks<ProjectDescription>;

export function readDescription(value: unknown): ProjectDescription | undefined {
  if (!isObject(value) || !passes<ProjectDescription>(PROJECT_CHECKS, value)) return undefined;
  // The default locale is one of the locales.
  if (!(value['locales'] as unknown[]).includes(value['defaultLocale'])) return undefined;
  return value as unknown as ProjectDescription;
}

function readProblem(value: unknown): RequestProblem | undefined {
  if (!isObject(value)) return undefined;
  const { field, path, locale, rule, message } = value;
  if (
    !isString(rule) ||
    !isString(message) ||
    !isOptional(field, isString) ||
    !isOptional(path, isString) ||
    !isOptional(locale, isString)
  ) {
    return undefined;
  }
  // Member by member: a problem carries what is named here and nothing else.
  return {
    ...(isString(field) ? { field } : {}),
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
      const { field, locale } = members;
      if (!isOptional(field, isString) || !isOptional(locale, isString)) return undefined;
      return {
        ok: false,
        code,
        ...(isString(field) ? { field } : {}),
        ...(isString(locale) ? { locale } : {}),
      };
    }
    default:
      return undefined;
  }
}
