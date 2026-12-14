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
   * compares with.
   */
  readonly value: GraphQLScalarType;
}
