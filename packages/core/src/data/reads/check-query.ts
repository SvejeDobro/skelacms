import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { MAX_SORTABLE_TEXT_LENGTH } from '../../schema/field-rules.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { Perspective } from '../../schema/infer-document.ts';
import { FORBIDDEN_KEYS, isPlainObject, shownKey } from '../shown-key.ts';
import { hasKind, type ScalarValue } from '../value-kind.ts';
import { checkValue } from './check-value.ts';
import { type CursorPosition, fingerprintOf, readCursor } from './cursor.ts';
import type { Comparison, FilterOperator, ListMatch, TextMatch } from './filter-operator.ts';
import type { ReadableField } from './readable-field.ts';
import { readableFields } from './readable-fields.ts';
import { filterOperatorsOf, readPartOf } from './read-parts.ts';
import { isSortable, MAX_SORT_KEYS, sortedBy, type SortKey } from './sort-key.ts';

/**
 * What a query may ask for (plan repository, ADR 0074, 0075, 0076, 0078).
 * The cursor of a list is read in `cursor.ts` and a single value in
 * `check-value.ts`; this function is still the only way to a checked query.
 *
 * This is the one place that decides whether the filter, the sort and the
 * limit of a list are acceptable. It reads nothing and builds no statement:
 * what it returns is a query in which every field is one of the list of the
 * perspective, every operator one of a fixed table and every value of the
 * type of its field. The translation to SQL takes only that.
 *
 * Security-critical. The rules it keeps:
 * - a field is named only if the perspective has it, and a field that is
 *   private there gets the answer of a field that does not exist;
 * - an operator comes from a fixed table per type; there is no regular
 *   expression and no pattern of the caller's;
 * - a value has exactly the type of its field, and nothing is converted;
 * - depth, number of conditions, number of values and the length of a text
 *   are limited, and a limit that is exceeded is refused, never cut;
 * - a problem names a path into the query and a rule, never a value.
 */

export const MAX_FILTER_DEPTH = 5;
export const MAX_CONDITIONS = 50;
export const MAX_VALUES_IN_A_LIST = 100;
export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;

/**
 * The mark of what `checkQuery` returned. The symbol is not exported, so
 * no other module can write a value of a type that carries it: a condition
 * or a query can only come out of the check. The translation to SQL takes
 * these types and nothing else, and the compiler, not a review, refuses a
 * condition put together by hand.
 */
const CHECKED: unique symbol = Symbol('checked by checkQuery');

interface Checked {
  readonly [CHECKED]: true;
}

function checked<const Value extends object>(value: Value): Value & Checked {
  return { ...value, [CHECKED]: true };
}

export type Condition = Checked & ConditionShape;

type ConditionShape =
  | { readonly kind: 'and' | 'or'; readonly conditions: readonly Condition[] }
  | { readonly kind: 'not'; readonly condition: Condition }
  | {
      readonly kind: 'compare';
      readonly field: ReadableField;
      readonly operator: Comparison;
      readonly value: ScalarValue;
    }
  | { readonly kind: 'in'; readonly field: ReadableField; readonly values: readonly ScalarValue[] }
  | {
      readonly kind: 'match';
      readonly field: ReadableField;
      readonly operator: TextMatch;
      readonly value: string;
    }
  /**
   * What a filter asks of a field that holds a list (ADR 0182): that the
   * list holds every one of the values, or at least one of them. `has` is
   * `every` of one value.
   */
  | {
      readonly kind: 'holds';
      readonly field: ReadableField;
      readonly which: 'every' | 'any';
      /** At least one, each of the kind of an element. */
      readonly values: readonly ScalarValue[];
    }
  /** Empty is no value or, for text, the empty string (ADR 0079). */
  | { readonly kind: 'empty'; readonly field: ReadableField; readonly isEmpty: boolean };

export interface CheckedQuery extends Checked {
  readonly perspective: Perspective;
  readonly locale: string;
  /** Every field the perspective has, for the selection. */
  readonly fields: ReadonlyMap<string, ReadableField>;
  readonly filter: Condition | undefined;
  /** A total order: `id` is always its last key (ADR 0076). */
  readonly sort: readonly SortKey[];
  readonly limit: number;
  /** The row the page starts after: a value for each key of the sort, in its order (ADR 0078). */
  readonly after: (CursorPosition & Checked) | undefined;
  /** Whether the read asked for fallback (ADR 0079). Part of what a cursor is bound to. */
  readonly fallback: boolean;
  /**
   * The locale an empty localized field takes its value from: the default
   * locale of the project, when the read asked for fallback and is not
   * itself in that locale. Otherwise there is nothing to fall back to.
   */
  readonly fallbackLocale: string | undefined;
  /** What a cursor of this list is bound to. */
  readonly fingerprint: string;
}

export type QueryRule =
  | 'notAnObject'
  | 'notAList'
  | 'forbiddenKey'
  /** A key of the query that is none of its parts. */
  | 'unknownKey'
  /** Not a field this query can name. A field that does not exist and one the perspective does not have are the same. */
  | 'unknownField'
  | 'unknownOperator'
  /** A value of another type than the field's. */
  | 'type'
  | 'invalidText'
  | 'tooLong'
  | 'option'
  | 'format'
  /** A decimal with more digits after the point, or before it, than its field holds. */
  | 'scale'
  | 'precision'
  /** An amount outside the range every amount has (ADR 0149). */
  | 'range'
  /** An amount of money compared where the currency is not one (ADR 0168). */
  | 'currency'
  /** A list or a group with nothing in it. */
  | 'empty'
  | 'tooDeep'
  | 'tooManyConditions'
  | 'tooManyValues'
  | 'tooManySortKeys'
  | 'duplicateSortKey'
  | 'idNotLast'
  /** A text that can be longer than a sort key may be (ADR 0081). */
  | 'notSortable'
  | 'direction'
  | 'limit'
  /** Not a cursor, or the cursor of another list. One rule and one message for every way to fail. */
  | 'cursor'
  | 'locale';

export interface QueryProblem {
  /** Where in the query, for example `filter.or[1].title.contains`. Keys a caller wrote are shortened. */
  readonly path: string;
  readonly rule: QueryRule;
  /** For people. It never repeats a value that was sent. */
  readonly message: string;
}

export interface QueryToCheck {
  readonly collection: CollectionDefinition;
  readonly perspective: Perspective;
  /** The locale the query reads, filters and sorts in. */
  readonly locale: string;
  /** The locales of the project. */
  readonly locales: readonly string[];
  /** The default locale of the project: where a missing translation falls back to, when asked (ADR 0079). */
  readonly defaultLocale: string;
  /** What the caller sent: `{ filter?, sort?, limit?, after?, fallback? }`. Nothing about it is trusted. */
  readonly input: unknown;
}

export type QueryCheck =
  | { readonly ok: true; readonly query: CheckedQuery }
  | { readonly ok: false; readonly problems: readonly QueryProblem[] };

const QUERY_KEYS: readonly string[] = ['filter', 'sort', 'limit', 'after', 'fallback'];

/** Checks a query. Reports every problem, not only the first. */
export function checkQuery(toCheck: QueryToCheck): QueryCheck {
  const { collection, perspective, input } = toCheck;
  const fields = readableFields(collection, perspective);
  const problems: QueryProblem[] = [];
  const report = (path: string, rule: QueryRule, message: string): void => {
    problems.push({ path, rule, message });
  };

  if (!toCheck.locales.includes(toCheck.locale)) {
    report('locale', 'locale', 'The locale of the query is not a locale of the project.');
  }
  if (!isPlainObject(input)) {
    report(
      '',
      'notAnObject',
      'A query is an object with the keys "filter", "sort", "limit", "after" and "fallback".',
    );
    return { ok: false, problems };
  }
  for (const key of Object.keys(input)) {
    if (!QUERY_KEYS.includes(key)) {
      report(
        shownKey(key),
        'unknownKey',
        'A query has the keys "filter", "sort", "limit", "after" and "fallback".',
      );
    }
  }

  const checker = new FilterChecker(collection, fields, report);
  const filter =
    Object.hasOwn(input, 'filter') && input['filter'] !== undefined
      ? checker.group(input['filter'], 'filter', 1)
      : undefined;
  const before = problems.length;
  const sort = checkSort(collection, fields, input['sort'], report);
  const sortIsGood = problems.length === before;
  const limit = checkLimit(input['limit'], report);

  // One option, true or false (ADR 0079). Nothing is read as "truthy".
  const asked: unknown = input['fallback'];
  if (asked !== undefined && typeof asked !== 'boolean') {
    report('fallback', 'type', '"fallback" is true or false.');
  }
  const fallback = asked === true;
  if (!toCheck.locales.includes(toCheck.defaultLocale)) {
    throw new TypeError('The default locale is one of the locales of the project.');
  }

  // A cursor belongs to one list: this collection, perspective and locale,
  // and this sort. Without a good sort there is nothing to hold it against.
  const fingerprint = fingerprintOf({
    collection,
    perspective,
    locale: toCheck.locale,
    fallback,
    sort,
  });
  let after: CursorPosition | undefined;
  if (Object.hasOwn(input, 'after') && input['after'] !== undefined && sortIsGood) {
    after = readCursor(input['after'], fingerprint, sort);
    if (after === undefined) {
      // The same words whatever was wrong with it: too long, not base64url,
      // not JSON, another version, another list, a value of another type.
      report(
        'after',
        'cursor',
        'This is not a cursor of this list. A cursor continues the list that returned it, with the same sort.',
      );
    }
  }

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    query: checked({
      perspective,
      locale: toCheck.locale,
      fields,
      filter: filter === undefined || isNothing(filter) ? undefined : filter,
      sort,
      limit,
      after: after === undefined ? undefined : checked(after),
      fallback,
      fallbackLocale:
        fallback && toCheck.locale !== toCheck.defaultLocale ? toCheck.defaultLocale : undefined,
      fingerprint,
    }),
  };
}

/** The error a refused query fails with. Its details hold the problems, and no value. */
export function queryRefused(
  collection: CollectionDefinition,
  problems: readonly QueryProblem[],
): CmsError {
  return new CmsError(
    ERROR_CODES.VALIDATION_FAILED,
    `A query of "${collection.name}" was refused: ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} with what was sent.`,
    { details: { collection: collection.name, problems } },
  );
}

type Reporter = (path: string, rule: QueryRule, message: string) => void;

/** An empty filter object: it holds for every document. */
function isNothing(condition: Condition): boolean {
  return condition.kind === 'and' && condition.conditions.length === 0;
}

class FilterChecker {
  private conditions = 0;
  private tooMany = false;
  private readonly collection: CollectionDefinition;
  private readonly fields: ReadonlyMap<string, ReadableField>;
  private readonly report: Reporter;

  constructor(
    collection: CollectionDefinition,
    fields: ReadonlyMap<string, ReadableField>,
    report: Reporter,
  ) {
    this.collection = collection;
    this.fields = fields;
    this.report = report;
  }

  /** An object of fields and of `and`, `or`, `not`; its parts are joined by "and". */
  group(input: unknown, path: string, depth: number): Condition | undefined {
    if (!isPlainObject(input)) {
      this.report(
        path,
        'notAnObject',
        'A filter is an object of fields and of "and", "or" and "not".',
      );
      return undefined;
    }
    const parts: Condition[] = [];
    let failed = false;
    const add = (condition: Condition | undefined): void => {
      if (condition === undefined) failed = true;
      else parts.push(condition);
    };

    for (const key of Object.keys(input)) {
      const value: unknown = input[key];
      const at = `${path}.${shownKey(key)}`;
      if (FORBIDDEN_KEYS.includes(key)) {
        this.report(at, 'forbiddenKey', 'This key is never accepted.');
        failed = true;
      } else if (key === 'and' || key === 'or') {
        add(this.list(key, value, at, depth));
      } else if (key === 'not') {
        if (depth >= MAX_FILTER_DEPTH) {
          this.tooDeep(at);
          failed = true;
        } else {
          const inner = this.group(value, at, depth + 1);
          add(inner === undefined ? undefined : checked({ kind: 'not', condition: inner }));
        }
      } else {
        // `Map.get` and not a property read: a key like "toString" names nothing.
        const field = this.fields.get(key);
        if (field === undefined) {
          // The same words for a field that does not exist and for one this
          // perspective does not have: the answer must not tell them apart.
          // For the same reason the message never suggests a name ("did you
          // mean …") and never lists the fields of the definition. If a
          // suggestion is ever added, it is taken from `this.fields`, the
          // list of this perspective, and from nothing else (ADR 0074).
          this.report(
            at,
            'unknownField',
            `This is not a field of "${this.collection.name}" that a query can name.`,
          );
          failed = true;
        } else {
          add(this.field(field, value, at));
        }
      }
    }
    if (failed) return undefined;
    return parts.length === 1 && parts[0] !== undefined
      ? parts[0]
      : checked({ kind: 'and', conditions: parts });
  }

  private tooDeep(path: string): void {
    this.report(
      path,
      'tooDeep',
      `A filter nests "and", "or" and "not" at most ${MAX_FILTER_DEPTH} deep.`,
    );
  }

  private list(
    kind: 'and' | 'or',
    input: unknown,
    path: string,
    depth: number,
  ): Condition | undefined {
    if (depth >= MAX_FILTER_DEPTH) {
      this.tooDeep(path);
      return undefined;
    }
    if (!Array.isArray(input)) {
      this.report(path, 'notAList', `"${kind}" takes a list of filters.`);
      return undefined;
    }
    if (input.length === 0) {
      this.report(path, 'empty', `"${kind}" takes at least one filter.`);
      return undefined;
    }
    if (input.length > MAX_CONDITIONS) {
      this.manyConditions(path);
      return undefined;
    }
    const conditions: Condition[] = [];
    let failed = false;
    for (const [index, item] of (input as unknown[]).entries()) {
      const condition = this.group(item, `${path}[${index}]`, depth + 1);
      if (condition === undefined) failed = true;
      else conditions.push(condition);
    }
    return failed ? undefined : checked({ kind, conditions });
  }

  private manyConditions(path: string): void {
    if (this.tooMany) return;
    this.tooMany = true;
    this.report(path, 'tooManyConditions', `A filter has at most ${MAX_CONDITIONS} conditions.`);
  }

  /**
   * The parts of a field whose value is held in several columns, joined by
   * "and" (ADR 0168): each part with operators of its own, and `null` for
   * the field itself. **The names of the parts and the names of the
   * operators are two closed lists, and which one is read here is known
   * from the type of the field:** an object that is a value never stands
   * in a filter.
   */
  private parts(
    field: ReadableField,
    parts: ReadonlyMap<string, ReadableField>,
    input: unknown,
    path: string,
  ): Condition | undefined {
    const words = [...parts.keys(), 'null'].map((name) => `"${name}"`).join(', ');
    if (!isPlainObject(input)) {
      this.report(path, 'notAnObject', `This field takes an object of its parts: ${words}.`);
      return undefined;
    }
    const keys = Object.keys(input);
    if (keys.length === 0) {
      this.report(path, 'empty', `This field takes at least one of ${words}.`);
      return undefined;
    }
    const conditions: Condition[] = [];
    const named = new Map<string, readonly FilterOperator[]>();
    let failed = false;
    for (const key of keys) {
      const at = `${path}.${shownKey(key)}`;
      const value: unknown = input[key];
      // `Map.get` and not a property read: a key like "toString" names nothing.
      const part = parts.get(key);
      if (key === 'null') {
        this.conditions += 1;
        if (this.conditions > MAX_CONDITIONS) {
          this.manyConditions(at);
          return undefined;
        }
        const condition = this.operator(field, 'null', value, at);
        if (condition === undefined) failed = true;
        else conditions.push(condition);
      } else if (part === undefined) {
        this.report(at, 'unknownOperator', `This field is filtered by ${words}.`);
        failed = true;
      } else {
        const condition = this.field(part, value, at);
        if (condition === undefined) failed = true;
        else conditions.push(condition);
        // What was asked of the part, for the rule its type has on the
        // parts together. Only names of operators the part has are kept.
        const allowed = filterOperatorsOf(part.type);
        named.set(
          key,
          isPlainObject(value) ? allowed.filter((operator) => Object.hasOwn(value, operator)) : [],
        );
      }
    }
    const refusal = readPartOf(field).parts?.refusal(field, named);
    if (refusal !== undefined) {
      this.report(`${path}.${refusal.part}`, refusal.rule, refusal.message);
      failed = true;
    }
    if (failed) return undefined;
    return conditions.length === 1 && conditions[0] !== undefined
      ? conditions[0]
      : checked({ kind: 'and', conditions });
  }

  /** The operators on one field, joined by "and". */
  private field(field: ReadableField, input: unknown, path: string): Condition | undefined {
    if (field.parts !== undefined) return this.parts(field, field.parts, input, path);
    if (!isPlainObject(input)) {
      this.report(
        path,
        'notAnObject',
        'A field takes an object of operators, for example { "eq": … }.',
      );
      return undefined;
    }
    const keys = Object.keys(input);
    if (keys.length === 0) {
      this.report(path, 'empty', 'A field takes at least one operator.');
      return undefined;
    }
    const allowed = filterOperatorsOf(field.type);
    const parts: Condition[] = [];
    let failed = false;
    for (const key of keys) {
      const at = `${path}.${shownKey(key)}`;
      this.conditions += 1;
      if (this.conditions > MAX_CONDITIONS) {
        this.manyConditions(at);
        return undefined;
      }
      const operator = allowed.find((candidate) => candidate === key);
      if (operator === undefined) {
        this.report(
          at,
          'unknownOperator',
          `This field takes the operators ${allowed.map((name) => `"${name}"`).join(', ')}.`,
        );
        failed = true;
        continue;
      }
      const condition = this.operator(field, operator, input[key], at);
      if (condition === undefined) failed = true;
      else parts.push(condition);
    }
    if (failed) return undefined;
    return parts.length === 1 && parts[0] !== undefined
      ? parts[0]
      : checked({ kind: 'and', conditions: parts });
  }

  private operator(
    field: ReadableField,
    operator: FilterOperator,
    input: unknown,
    path: string,
  ): Condition | undefined {
    if (operator === 'null') {
      if (typeof input !== 'boolean') {
        this.report(path, 'type', '"null" takes true or false.');
        return undefined;
      }
      return checked({ kind: 'empty', field, isEmpty: input });
    }
    if (operator === 'in') {
      if (!Array.isArray(input)) {
        this.report(path, 'notAList', '"in" takes a list of values.');
        return undefined;
      }
      if (input.length === 0) {
        this.report(path, 'empty', '"in" takes at least one value.');
        return undefined;
      }
      if (input.length > MAX_VALUES_IN_A_LIST) {
        this.report(path, 'tooManyValues', `"in" takes at most ${MAX_VALUES_IN_A_LIST} values.`);
        return undefined;
      }
      const values: ScalarValue[] = [];
      let failed = false;
      for (const [index, item] of (input as unknown[]).entries()) {
        const value = this.value(field, item, `${path}[${index}]`);
        if (value === undefined) failed = true;
        else values.push(value);
      }
      return failed ? undefined : checked({ kind: 'in', field, values });
    }
    if (operator === 'has' || operator === 'hasAll' || operator === 'hasAny') {
      return this.holds(field, operator, input, path);
    }
    const value = this.value(field, input, path);
    if (value === undefined) return undefined;
    if (operator === 'contains' || operator === 'startsWith') {
      // Only a type of the kind text has these operators; the kind was checked.
      if (!hasKind('text', value)) {
        this.report(path, 'type', 'This operator compares text.');
        return undefined;
      }
      return checked({ kind: 'match', field, operator, value });
    }
    return checked({ kind: 'compare', field, operator, value });
  }

  /**
   * An operator of a list (ADR 0182). `has` takes one value. `hasAll` and
   * `hasAny` take a list of them: at least one, since an empty list would
   * ask for every document with a value or for none, and at most as many
   * as a value of the field can hold. Nothing is converted: one value is
   * no list of one. Each value comes through the one door of a value of a
   * query, as an item of `in` does.
   */
  private holds(
    field: ReadableField,
    operator: ListMatch,
    input: unknown,
    path: string,
  ): Condition | undefined {
    // Only a type whose column holds a list has these operators.
    if (!readPartOf(field).isList) {
      this.report(path, 'unknownOperator', 'This operator asks about a list.');
      return undefined;
    }
    if (operator === 'has') {
      const value = this.value(field, input, path);
      return value === undefined
        ? undefined
        : checked({ kind: 'holds', field, which: 'every', values: [value] });
    }
    if (!Array.isArray(input)) {
      this.report(path, 'notAList', `"${operator}" takes a list of values.`);
      return undefined;
    }
    if (input.length === 0) {
      this.report(path, 'empty', `"${operator}" takes at least one value.`);
      return undefined;
    }
    const most = field.maxItems ?? MAX_VALUES_IN_A_LIST;
    if (input.length > most) {
      this.report(
        path,
        'tooManyValues',
        `"${operator}" takes at most ${most} ${most === 1 ? 'value' : 'values'}: as many as a value of the field can hold.`,
      );
      return undefined;
    }
    const values: ScalarValue[] = [];
    let failed = false;
    for (const [index, item] of (input as unknown[]).entries()) {
      const value = this.value(field, item, `${path}[${index}]`);
      if (value === undefined) failed = true;
      else values.push(value);
    }
    return failed
      ? undefined
      : checked({ kind: 'holds', field, which: operator === 'hasAll' ? 'every' : 'any', values });
  }

  /** A value of the type of the field, as it will be bound. */
  private value(field: ReadableField, input: unknown, path: string): ScalarValue | undefined {
    const result = checkValue(field, input);
    if (result.ok) return result.value;
    this.report(path, result.rule, result.message);
    return undefined;
  }
}

function checkSort(
  collection: CollectionDefinition,
  fields: ReadonlyMap<string, ReadableField>,
  input: unknown,
  report: Reporter,
): readonly SortKey[] {
  const keys: SortKey[] = [];
  if (input === undefined) {
    // The default order of the collection, or the newest first (ADR 0076).
    for (const rule of collection.defaultSort ?? []) {
      const field = fields.get(rule.field);
      if (field === undefined) {
        // The config validator refuses a default sort by a field that the
        // published perspective does not have (ADR 0074).
        throw new CmsError(
          ERROR_CODES.CONFIG_PRIVATE_DEFAULT_SORT,
          `The default sort of "${collection.name}" names a field this perspective does not have. This definition did not pass the config validator.`,
        );
      }
      if (!isSortable(field)) {
        throw new CmsError(
          ERROR_CODES.CONFIG_DEFAULT_SORT_NOT_SORTABLE,
          `The default sort of "${collection.name}" names a text a list cannot be sorted by. This definition did not pass the config validator.`,
        );
      }
      keys.push({ field: sortedBy(field), direction: rule.direction });
    }
    const created = fields.get('_createdAt');
    if (keys.length === 0 && created !== undefined)
      keys.push({ field: created, direction: 'desc' });
  } else if (!Array.isArray(input)) {
    report('sort', 'notAList', 'A sort is a list of { "field", "direction" }.');
    return keys;
  } else if (input.length > MAX_SORT_KEYS) {
    report('sort', 'tooManySortKeys', `A sort has at most ${MAX_SORT_KEYS} keys.`);
    return keys;
  } else {
    input.forEach((item: unknown, index) => {
      const path = `sort[${index}]`;
      if (!isPlainObject(item)) {
        report(path, 'notAnObject', 'A sort key is { "field", "direction" }.');
        return;
      }
      for (const key of Object.keys(item)) {
        if (key !== 'field' && key !== 'direction') {
          report(
            `${path}.${shownKey(key)}`,
            'unknownKey',
            'A sort key has "field" and "direction".',
          );
        }
      }
      const name: unknown = item['field'];
      const direction: unknown = item['direction'];
      const named = typeof name === 'string' ? fields.get(name) : undefined;
      // What the list is ordered by: the field, or the part of it that its
      // type sorts by (ADR 0168). Whether it can be sorted is asked of the
      // field as it was named.
      const field = named !== undefined && isSortable(named) ? sortedBy(named) : named;
      if (field === undefined) {
        report(
          `${path}.field`,
          'unknownField',
          `This is not a field of "${collection.name}" that a query can name.`,
        );
      } else if (keys.some((key) => key.field.name === field.name)) {
        report(`${path}.field`, 'duplicateSortKey', 'A sort names a field once.');
      } else if (keys.some((key) => key.field.name === 'id')) {
        report(`${path}.field`, 'idNotLast', '"id" is unique, so it is the last key of a sort.');
      } else if (!isSortable(field)) {
        // Decided by the definition, never by the data: the value of a sort
        // key must fit the cursor of the list (ADR 0081).
        report(
          `${path}.field`,
          'notSortable',
          `A list cannot be sorted by this field. A text orders a list only when its field limits it to at most ${MAX_SORTABLE_TEXT_LENGTH} characters, and money only when its field has one currency.`,
        );
      }
      if (direction !== 'asc' && direction !== 'desc') {
        report(`${path}.direction`, 'direction', 'A direction is "asc" or "desc".');
      } else if (field !== undefined) {
        keys.push({ field, direction });
      }
    });
  }

  // `id` makes the order total, in the direction of the key before it.
  const id = fields.get('id');
  const last = keys.at(-1);
  if (id !== undefined && last?.field.name !== 'id') {
    keys.push({ field: id, direction: last?.direction ?? 'asc' });
  }
  return keys;
}

function checkLimit(input: unknown, report: Reporter): number {
  if (input === undefined) return DEFAULT_LIMIT;
  if (typeof input !== 'number' || !Number.isInteger(input) || input < 1 || input > MAX_LIMIT) {
    // Refused and not lowered: the caller would believe it got what it asked for.
    report('limit', 'limit', `A limit is a whole number from 1 to ${MAX_LIMIT}.`);
    return DEFAULT_LIMIT;
  }
  return input;
}
