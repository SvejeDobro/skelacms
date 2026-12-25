import { AMOUNT_PATTERN, MAX_AMOUNT_LENGTH } from '../../data/money.ts';

import type { SchemaPart } from './schema-part.ts';

// An amount of money and its currency (plan repository, ADR 0149). The one
// type whose value is an object (ADR 0170): the amount as a string of
// digits in the smallest unit, and one of the currencies of the field.
export const moneySchema: SchemaPart<'money'> = {
  rules: (field) => ({
    type: 'money',
    currencies: field.currencies,
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
  }),
  // The range of an amount and the limits of the field are rules no JSON
  // Schema states for a string: the data layer checks them.
  describeWrite: (rules) => ({
    type: ['object', 'null'],
    properties: {
      amount: {
        type: 'string',
        pattern: AMOUNT_PATTERN,
        maxLength: MAX_AMOUNT_LENGTH,
        description: 'The amount in the smallest unit of the currency: cents for EUR.',
      },
      currency: { type: 'string', enum: [...rules.currencies] },
    },
    required: ['amount', 'currency'],
    additionalProperties: false,
  }),
  shape: () => ({ type: ['object', 'null'] }),
  graphqlFilter: 'MoneyFilter',
  graphqlListFilter: undefined,
};

/**
 * The names a GraphQL schema has for money beside its filter (ADR 0149,
 * 0168): the value, its input, and the filters of its two parts. One of
 * each for the whole schema, and no collection may give any of them.
 */
export const MONEY_GRAPHQL_NAMES = {
  value: 'Money',
  input: 'MoneyInput',
  amountFilter: 'MoneyAmountFilter',
  currencyFilter: 'MoneyCurrencyFilter',
} as const;
