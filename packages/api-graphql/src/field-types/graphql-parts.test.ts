import type { FieldType } from '@skelacms/core';
import { GraphQLInt, GraphQLString } from 'graphql';
import { describe, expect, test } from 'vitest';

import type { GraphqlPart } from './graphql-part.ts';
import { forEveryFieldType, GRAPHQL_PARTS } from './graphql-parts.ts';

describe('the registry of the GraphQL schemas', () => {
  test('does not compile without one field type, nor with a part that lacks its member', () => {
    const withoutDate = {
      text: GRAPHQL_PARTS.text,
      slug: GRAPHQL_PARTS.slug,
      enum: GRAPHQL_PARTS.enum,
    };
    // @ts-expect-error A registry must have a part for every field type.
    const incomplete: Readonly<Record<FieldType, GraphqlPart>> = withoutDate;
    // @ts-expect-error A part must say how a value travels.
    const empty: GraphqlPart = {};

    expect(Object.keys(incomplete)).not.toContain('date');
    expect(empty).toEqual({});
  });

  test('gives one value for every field type, in the order of the registry', () => {
    const made = forEveryFieldType((type, part) => `${type}:${part.value.name}`);

    expect(Object.keys(made)).toEqual(Object.keys(GRAPHQL_PARTS));
    expect(made.date).toBe(`date:${GraphQLString.name}`);
    // 32 bits, as the column and the check of a write (ADR 0148).
    expect(made.integer).toBe(`integer:${GraphQLInt.name}`);
  });
});
