import { GraphQLBoolean } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// GraphQL refuses 0, 1 and "true" where a `Boolean` stands (plan
// repository, ADR 0147), and the data layer checks again what it is given
// (ADR 0154).
export const booleanGraphql: GraphqlPart = { value: GraphQLBoolean };
