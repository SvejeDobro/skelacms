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

function readOption(value: unknown): OptionDescription | undefined {
  if (!isObject(value) || !isString(value['value']) || !isOptional(value['label'], isText)) {
    return undefined;
  }
  return value as unknown as OptionDescription;
}

function readField(value: unknown): FieldDescription | undefined {
  if (!isObject(value)) return undefined;
  const { name, type, label, required, localized, multiline, maxLength, options, from } = value;
  if (
    !isString(name) ||
    !isFieldType(type) ||
    !isOptional(label, isText) ||
    !(isBoolean(required) || required === 'always') ||
    !isBoolean(localized) ||
    !isBoolean(value['private']) ||
    !isOptional(multiline, isBoolean) ||
    !isOptional(maxLength, isLength) ||
    !isOptional(from, isString) ||
    !isBoolean(value['filterable']) ||
    !isBoolean(value['sortable'])
  ) {
    return undefined;
  }
  if (options !== undefined) {
    if (!Array.isArray(options) || options.some((option) => readOption(option) === undefined)) {
      return undefined;
    }
  }
  // An enum without options, or a slug without a source, is no field a form can show.
  if (type === 'enum' && options === undefined) return undefined;
  if (type === 'slug' && from === undefined) return undefined;
  return value as unknown as FieldDescription;
}

function isSortRule(value: unknown): boolean {
  return (
    isObject(value) &&
    isString(value['field']) &&
    (value['direction'] === 'asc' || value['direction'] === 'desc')
  );
}

function readCollection(value: unknown): CollectionDescription | undefined {
  if (!isObject(value)) return undefined;
  const { name, labels, drafts, titleField, defaultSort, fields } = value;
  if (
    !isString(name) ||
    !isObject(labels) ||
    !isText(labels['singular']) ||
    !isText(labels['plural']) ||
    !isBoolean(drafts) ||
    !isOptional(titleField, isString) ||
    !Array.isArray(fields) ||
    fields.some((field) => readField(field) === undefined)
  ) {
    return undefined;
  }
  if (defaultSort !== undefined && !(Array.isArray(defaultSort) && defaultSort.every(isSortRule))) {
    return undefined;
  }
  return value as unknown as CollectionDescription;
}

export function readDescription(value: unknown): ProjectDescription | undefined {
  if (!isObject(value)) return undefined;
  const { locales, defaultLocale, collections } = value;
  if (
    !Array.isArray(locales) ||
    !locales.every(isString) ||
    !isString(defaultLocale) ||
    !locales.includes(defaultLocale) ||
    !Array.isArray(collections) ||
    collections.some((collection) => readCollection(collection) === undefined)
  ) {
    return undefined;
  }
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
