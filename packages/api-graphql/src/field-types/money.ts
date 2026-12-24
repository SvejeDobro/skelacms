import { GraphQLString } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// Money is an object with two members (plan repository, ADR 0149). **The
// amount travels as `String`, never as `Int` or `Float`:** it is a whole
// number of up to 2^53 - 1 in the smallest unit, past what `Int` holds,
// and a float is the loss this type exists to avoid. The currency is a
// `String` and not an enum: which currencies a field has is the field's
// to say, and the type is one for the whole schema.
//
// No scalar of its own (ADR 0119): a value from a variable and one written
// in the document reach the data layer as the same object, and the form of
// the amount, its range and the currency are checked there, with one
// message for both transports.
export const moneyGraphql: GraphqlPart = {
  value: { members: { amount: GraphQLString, currency: GraphQLString } },
};
