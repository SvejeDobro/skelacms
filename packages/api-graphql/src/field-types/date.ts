import { GraphQLString } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// The golden example of a field type in the GraphQL schemas (plan
// repository, ADR 0146): everything they know of a date is in this object.
//
// A date travels as it does in REST, as the text "2026-12-14", and no
// scalar of its own: the data layer checks it, with one message for both
// transports.
export const dateGraphql: GraphqlPart = { value: GraphQLString };
