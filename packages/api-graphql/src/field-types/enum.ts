import { GraphQLString } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// The value of an option, as a string: the options of a field make no GraphQL enum.
export const enumGraphql: GraphqlPart = { value: GraphQLString };
