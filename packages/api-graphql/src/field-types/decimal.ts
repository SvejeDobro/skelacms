import { GraphQLString } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// A decimal travels as it does in REST, as the text "2.50", and never as
// `Float` (plan repository, ADR 0150): a float is the loss this type
// exists to avoid. No scalar of its own (ADR 0119): the data layer checks
// the text, with one message for both transports.
export const decimalGraphql: GraphqlPart = { value: GraphQLString };
