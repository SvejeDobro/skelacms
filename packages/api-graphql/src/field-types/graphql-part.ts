import type { GraphQLScalarType } from 'graphql';

/**
 * What the GraphQL schemas know of one field type (plan repository,
 * ADR 0146). Each type has one, in a file of its own beside this one, and
 * `GRAPHQL_PARTS` holds them all.
 *
 * It is not generic in the type and needs no pairing function: nothing
 * here takes the field itself.
 */
export interface GraphqlPart {
  /**
   * How a value of the type travels: as the field of a document, as the
   * member of the input of a write, and as what an operator of its filter
   * compares with. A scalar, or for a value that is an object its members.
   */
  readonly value: GraphQLScalarType | MembersOfAValue;
}

/**
 * A value that is an object (plan repository, ADR 0149, 0170): how each of
 * its members travels. A schema has one object type and one input for it,
 * with every member required, under the names the core gives
 * (`SHARED_GRAPHQL_TYPES.values`); its filter goes by its parts, which the
 * core names too (ADR 0168).
 */
export interface MembersOfAValue {
  readonly members: Readonly<Record<string, GraphQLScalarType>>;
}

export function isMembers(value: GraphqlPart['value']): value is MembersOfAValue {
  return 'members' in value;
}
