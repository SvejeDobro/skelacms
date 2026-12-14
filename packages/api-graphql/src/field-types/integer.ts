import { GraphQLInt } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// The scalar has the range of the field: 32 bits (plan repository, ADR
// 0148). GraphQL refuses a string or a fraction where an `Int` stands, and
// the data layer checks again what it is given (ADR 0154).
export const integerGraphql: GraphqlPart = { value: GraphQLInt };
