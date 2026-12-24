import { GraphQLString } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// An instant travels as it does in REST, as the text
// "2026-12-14T21:30:00.000Z", and no scalar of its own (plan repository,
// ADR 0119, 0152): the data layer checks it, with one message for both
// transports.
export const datetimeGraphql: GraphqlPart = { value: GraphQLString };
