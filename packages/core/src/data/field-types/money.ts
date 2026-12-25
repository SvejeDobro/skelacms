import { currencyDecimals } from '../../schema/currencies.ts';
import { moneySchema } from '../../schema/field-types/money.ts';
import { furtherColumnName } from '../migrations/database-names.ts';
import { AMOUNT_IN_WORDS, amountFault, compareAmounts, MAX_AMOUNT } from '../money.ts';
import type { ReadPart } from '../reads/read-part.ts';
import { refused } from '../reads/value-check.ts';
import type { Found } from '../writes/write-rule.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

const MEMBERS: readonly string[] = ['amount', 'currency'];

/** The whole of an amount as the number of a rule of the storage model: exact, since an amount is within 2^53 - 1. */
const asNumber = (amount: string): number => Number(BigInt(amount));

function ofMember(name: string, member: string, value: unknown): Found | undefined {
  if (value === undefined) {
    return {
      rule: 'required',
      at: [member],
      message: `"${name}" is an amount and a currency: both are required, or null for no value.`,
    };
  }
  return typeof value === 'string'
    ? undefined
    : { rule: 'type', at: [member], message: `The ${member} of "${name}" is a string.` };
}

// An amount of money and its currency (plan repository, ADR 0149, 0171):
// two columns for one field, the amount as `bigint` in the smallest unit
// and the currency as text. **No JavaScript number ever holds an amount.**
// It is a string in a write, in a filter and in a cursor, the statement
// casts it, and the database returns it as text. Nothing is converted and
// nothing is rounded: the core stores and compares.
export const moneyData: DataPart<'money'> = {
  kind: 'object',
  columnType: () => 'bigint',
  collation: null,
  // The range every amount has, narrowed by the limits of the field; the
  // currency one of the list; and both columns empty or both set.
  checks: (field, column) => {
    const currency = furtherColumnName(column, 'currency');
    return [
      {
        rule: 'range',
        column,
        min: field.min === undefined ? -Number(MAX_AMOUNT) : asNumber(field.min),
        max: field.max === undefined ? Number(MAX_AMOUNT) : asNumber(field.max),
      },
      { rule: 'oneOf', column: currency, values: [...field.currencies] },
      { rule: 'together', columns: [column, currency] },
    ];
  },
  listOf: () => undefined,
  members: {
    list: [
      { name: 'amount', type: 'amountPart', suffix: null },
      {
        name: 'currency',
        type: 'currencyPart',
        suffix: 'currency',
        columnType: 'text',
        collation: 'C',
      },
    ],
    split: (value) => {
      const { amount, currency } = value;
      if (typeof amount !== 'string' || typeof currency !== 'string') {
        throw new TypeError('A value of money that passed the check of a write has both members.');
      }
      return { amount, currency };
    },
  },
  isSafeTypeChange: () => false,
  carriesOver: () => undefined,
  // Only a field with one currency takes `index`: the config validator
  // refuses it on any other (ADR 0149).
  indexMethod: () => 'btree',
  notStorable: () => undefined,
  emptyStringIsNoValue: false,
  // The members first, each in turn, then the limits of the field. A key
  // that is no member is a problem of the value: its name is not repeated.
  checkWrite: (name, field, value) => {
    if (Object.keys(value).some((key) => !MEMBERS.includes(key))) {
      return {
        rule: 'unknownMember',
        message: `"${name}" has the members "amount" and "currency", and no other.`,
      };
    }
    const { amount, currency } = value;
    const ofAmount = ofMember(name, 'amount', amount);
    if (ofAmount !== undefined) return ofAmount;
    const ofCurrency = ofMember(name, 'currency', currency);
    if (ofCurrency !== undefined) return ofCurrency;
    if (typeof amount !== 'string' || typeof currency !== 'string') {
      throw new TypeError('Both members were checked to be strings.');
    }

    const fault = amountFault(amount);
    if (fault === 'format') {
      return {
        rule: 'format',
        at: ['amount'],
        message: `The amount of "${name}" is ${AMOUNT_IN_WORDS}.`,
      };
    }
    if (fault === 'range') {
      return {
        rule: 'range',
        at: ['amount'],
        message: `The amount of "${name}" is outside the range of an amount, which is 2^53 - 1 either way.`,
      };
    }
    const rules = moneySchema.rules(field);
    if (!rules.currencies.includes(currency)) {
      return {
        rule: 'option',
        at: ['currency'],
        message: `The currency of "${name}" is not one of the currencies of the field.`,
      };
    }
    if (rules.min !== undefined && compareAmounts(amount, rules.min) < 0) {
      return {
        rule: 'min',
        at: ['amount'],
        message: `The amount of "${name}" is below ${rules.min}.`,
      };
    }
    if (rules.max !== undefined && compareAmounts(amount, rules.max) > 0) {
      return {
        rule: 'max',
        at: ['amount'],
        message: `The amount of "${name}" is above ${rules.max}.`,
      };
    }
    return undefined;
  },
  now: undefined,
  // The currencies with their decimals: how a client learns what the
  // smallest unit of each is (ADR 0169). The table is read here and
  // nowhere outside the core.
  describe: (field, every) =>
    describedAs('money', every, {
      currencies: field.currencies.map((code) => {
        const decimals = currencyDecimals(code);
        if (decimals === undefined) {
          throw new TypeError(
            'A currency of a money field is a code of the table of currencies. The config validator refuses any other.',
          );
        }
        return { code, decimals };
      }),
      ...(field.min === undefined ? {} : { min: field.min }),
      ...(field.max === undefined ? {} : { max: field.max }),
    }),
  readable: (field) => ({ options: field.currencies }),
  read: {
    kind: 'object',
    // Of the field itself only whether it is empty; everything else is asked of a part (ADR 0168).
    operators: ['null'],
    // No operator takes a whole value: a value of a filter is never an object (ADR 0170).
    checkValue: () => refused('type', 'A money field is filtered by its amount and its currency.'),
    // An order of amounts across currencies means nothing (ADR 0149).
    isSortable: (field) => field.options?.length === 1,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    comparedAs: 'bound',
    selectedAs: 'stored',
    canBeEmpty: true,
    isList: false,
    parts: {
      // Both or neither: the table holds no row with one (`together`), and
      // a value is never guessed from half of it.
      joined: (parts) => {
        const amount = parts['amount'] ?? null;
        const currency = parts['currency'] ?? null;
        if (amount === null && currency === null) return null;
        if (typeof amount !== 'string' || typeof currency !== 'string') {
          throw new TypeError(
            'The database returned an amount without its currency, or the other way round.',
          );
        }
        return { amount, currency };
      },
      sortedBy: 'amount',
      // "Less than 10 EUR" never matches a price in USD: an amount is
      // compared only where the currency is one. `in` does not make it one.
      refusal: (field, named) => {
        const comparesAmount = (named.get('amount') ?? []).length > 0;
        const fixesCurrency =
          field.options?.length === 1 || (named.get('currency') ?? []).includes('eq');
        return comparesAmount && !fixesCurrency
          ? {
              part: 'amount',
              rule: 'currency',
              message:
                'An amount is compared within one currency. This field has several: name one with "currency": { "eq": … } beside the amount.',
            }
          : undefined;
      },
    },
  },
};

/** The amount of money as a query reads it: text, compared as a whole number (ADR 0168). */
export const amountRead: ReadPart<'text'> = {
  kind: 'text',
  operators: ['eq', 'ne', 'in', 'lt', 'lte', 'gt', 'gte'],
  checkValue: (_field, input) => {
    const fault = amountFault(input);
    if (fault === undefined) return { ok: true, value: input };
    return fault === 'format'
      ? refused('format', `An amount is a string: ${AMOUNT_IN_WORDS}.`)
      : refused('range', 'An amount is within 2^53 - 1 either way.');
  },
  isSortable: () => true,
  emptyStringIsNoValue: false,
  ordersByLocale: false,
  // Bound as text and cast in the statement, and read as text by a cast:
  // the driver would make a `bigint` a string of its own or a number.
  comparedAs: 'wholeNumber',
  selectedAs: 'asText',
  canBeEmpty: true,
  isList: false,
  parts: undefined,
};

/** The currency of money as a query reads it: one of the currencies of its field. */
export const currencyRead: ReadPart<'text'> = {
  kind: 'text',
  operators: ['eq', 'ne', 'in'],
  checkValue: (field, input) =>
    field.options?.includes(input) === true
      ? { ok: true, value: input }
      : refused('option', 'This is not one of the currencies of the field.'),
  // A list is never sorted by a currency alone.
  isSortable: () => false,
  emptyStringIsNoValue: false,
  ordersByLocale: false,
  comparedAs: 'bound',
  selectedAs: 'stored',
  canBeEmpty: true,
  isList: false,
  parts: undefined,
};
