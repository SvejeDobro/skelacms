import { GraphQLString } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// A slug is a string.
export const slugGraphql: GraphqlPart = { value: GraphQLString };
