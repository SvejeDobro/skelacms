import { GraphQLString } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// A text is a string.
export const textGraphql: GraphqlPart = { value: GraphQLString };
