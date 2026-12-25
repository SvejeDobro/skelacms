import type { FieldType, ListType } from '@skelacms/core';

import { booleanGraphql } from './boolean.ts';
import { dateGraphql } from './date.ts';
import { datetimeGraphql } from './datetime.ts';
import { decimalGraphql } from './decimal.ts';
import { enumGraphql } from './enum.ts';
import type { GraphqlPart } from './graphql-part.ts';
import { integerGraphql } from './integer.ts';
import { jsonGraphql } from './json.ts';
import { moneyGraphql } from './money.ts';
import { slugGraphql } from './slug.ts';
import { textGraphql } from './text.ts';

/**
 * What the GraphQL schemas know of every field type (plan repository,
 * ADR 0146). A type that is missing here does not compile.
 */
export const GRAPHQL_PARTS = {
  text: textGraphql,
  slug: slugGraphql,
  enum: enumGraphql,
  date: dateGraphql,
  datetime: datetimeGraphql,
  integer: integerGraphql,
  decimal: decimalGraphql,
  boolean: booleanGraphql,
  money: moneyGraphql,
  json: jsonGraphql,
} satisfies Readonly<Record<FieldType, GraphqlPart>>;

/**
 * How an element travels, for every type of list a field may hold (plan
 * repository, ADR 0180, 0182): the part of the field type whose values the
 * list is of. A type of list that is missing here does not compile.
 */
export const GRAPHQL_LIST_PARTS = {
  optionList: enumGraphql,
} satisfies Readonly<Record<ListType, GraphqlPart>>;

/** One value for every type of list, made from the type and the part of its elements. */
export function forEveryListType<Value>(
  make: (type: ListType, part: GraphqlPart) => Value,
): Record<ListType, Value> {
  return { optionList: make('optionList', GRAPHQL_LIST_PARTS.optionList) };
}

/**
 * One value for every field type, made from the type and its part. In the
 * order of the registry, which is the order the types of a schema are
 * printed in.
 */
export function forEveryFieldType<Value>(
  make: (type: FieldType, part: GraphqlPart) => Value,
): Record<FieldType, Value> {
  return {
    text: make('text', GRAPHQL_PARTS.text),
    slug: make('slug', GRAPHQL_PARTS.slug),
    enum: make('enum', GRAPHQL_PARTS.enum),
    date: make('date', GRAPHQL_PARTS.date),
    datetime: make('datetime', GRAPHQL_PARTS.datetime),
    integer: make('integer', GRAPHQL_PARTS.integer),
    decimal: make('decimal', GRAPHQL_PARTS.decimal),
    boolean: make('boolean', GRAPHQL_PARTS.boolean),
    money: make('money', GRAPHQL_PARTS.money),
    json: make('json', GRAPHQL_PARTS.json),
  };
}
