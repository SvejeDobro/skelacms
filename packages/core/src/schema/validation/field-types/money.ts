import Type from 'typebox';

import { AMOUNT_IN_WORDS, amountFault, compareAmounts } from '../../../data/money.ts';
import { columnName, furtherColumnName } from '../../../data/migrations/database-names.ts';
import { ERROR_CODES } from '../../../errors/error-codes.ts';
import { currencyDecimals } from '../../currencies.ts';
import type { MoneyField } from '../../field-definition.ts';
import { baseFieldOptions, fieldId, strict, text } from '../field-schema-options.ts';
import { quoteList } from '../quote-list.ts';

import type { FieldAt, ValidationPart } from './validation-part.ts';

const amount = Type.String({ description: `an amount as a string: ${AMOUNT_IN_WORDS}` });

export const MoneyFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('money'),
    ...baseFieldOptions,
    currencies: Type.Array(text, {
      description: 'a list of currency codes, for example ["EUR"]',
    }),
    min: Type.Optional(amount),
    max: Type.Optional(amount),
    default: Type.Optional(
      Type.Object(
        { amount, currency: text },
        { ...strict, description: 'a whole value, { amount, currency }' },
      ),
    ),
  },
  strict,
);

/** Why a text of a definition is no amount, in words. */
function inWords(fault: 'format' | 'range'): string {
  return fault === 'format'
    ? `is not an amount. An amount is ${AMOUNT_IN_WORDS}`
    : 'is outside the range of an amount, which is 2^53 - 1 either way';
}

/** Exactly one currency: what a sort, an index and a default sort ask of a money field (ADR 0149). */
function hasOneCurrency(field: object): boolean {
  const currencies: unknown = 'currencies' in field ? field.currencies : undefined;
  return Array.isArray(currencies) && currencies.length === 1;
}

function checkMoney(field: MoneyField, { path, fields, report }: FieldAt): void {
  const { currencies, min, max } = field;
  if (currencies.length === 0) {
    report(
      `${path}.currencies`,
      ERROR_CODES.CONFIG_MONEY_WITHOUT_CURRENCIES,
      'A money field needs at least one currency.',
    );
  }
  const decimals = new Set<number>();
  currencies.forEach((code, index) => {
    const known = currencyDecimals(code);
    if (known === undefined) {
      // The code is the author's and may be anything: the message does not repeat it.
      report(
        `${path}.currencies[${index}]`,
        ERROR_CODES.CONFIG_UNKNOWN_CURRENCY,
        'This is not a currency of the table of currencies. A currency is a code of ISO 4217 in capital letters, for example "EUR".',
      );
    } else {
      decimals.add(known);
    }
    if (currencies.indexOf(code) !== index) {
      report(
        `${path}.currencies[${index}]`,
        ERROR_CODES.CONFIG_DUPLICATE_CURRENCY,
        `This currency is already option ${currencies.indexOf(code)} of the list.`,
      );
    }
  });

  // The name of the second column is the field's, with a suffix (ADR 0156):
  // no other field of the collection may have a column of that name.
  const name = path.slice(path.lastIndexOf('.') + 1);
  const taken = furtherColumnName(columnName(name), 'currency');
  for (const other of fields.keys()) {
    if (other !== name && columnName(other) === taken) {
      report(
        path,
        ERROR_CODES.CONFIG_DUPLICATE_NAME,
        `The currency of "${name}" is stored in the column "${taken}", which is the column of the field "${other}". Rename one of the two.`,
      );
    }
  }

  if (field.unique !== undefined) {
    report(
      `${path}.unique`,
      ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
      'A money field does not take "unique".',
    );
  }
  if (field.index === true && currencies.length !== 1) {
    report(
      `${path}.index`,
      ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
      'A money field takes "index" only with exactly one currency: an order of amounts across currencies means nothing.',
    );
  }

  const limits = [
    ['min', min],
    ['max', max],
  ] as const;
  let fit = true;
  for (const [option, value] of limits) {
    if (value === undefined) continue;
    const fault = amountFault(value);
    if (fault !== undefined) {
      fit = false;
      report(`${path}.${option}`, ERROR_CODES.CONFIG_INVALID_LIMIT, `${option} ${inWords(fault)}.`);
    }
  }
  // A limit is an amount in the smallest unit: with currencies of other
  // decimals it would mean another sum in each (ADR 0169).
  if ((min !== undefined || max !== undefined) && decimals.size > 1) {
    report(
      `${path}.${min !== undefined ? 'min' : 'max'}`,
      ERROR_CODES.CONFIG_MONEY_LIMIT_MIXED_DECIMALS,
      'A money field takes "min" and "max" only when all its currencies have the same number of decimals: a limit is in the smallest unit, and would be another sum in each currency.',
    );
  }
  if (fit && min !== undefined && max !== undefined && compareAmounts(min, max) > 0) {
    report(`${path}.min`, ERROR_CODES.CONFIG_MIN_ABOVE_MAX, `min (${min}) is above max (${max}).`);
  }

  const value = field.default;
  if (value === undefined) return;
  if (!currencies.includes(value.currency)) {
    report(
      `${path}.default.currency`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The currency of the default is not one of the currencies of the field: ${quoteList(currencies)}.`,
    );
  }
  const fault = amountFault(value.amount);
  if (fault !== undefined) {
    report(
      `${path}.default.amount`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The amount of the default ${inWords(fault)}.`,
    );
  } else if (fit && min !== undefined && compareAmounts(value.amount, min) < 0) {
    report(
      `${path}.default.amount`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The amount of the default is below min (${min}).`,
    );
  } else if (fit && max !== undefined && compareAmounts(value.amount, max) > 0) {
    report(
      `${path}.default.amount`,
      ERROR_CODES.CONFIG_INVALID_DEFAULT,
      `The amount of the default is above max (${max}).`,
    );
  }
}

export const moneyValidation: ValidationPart<'money'> = {
  schema: MoneyFieldSchema,
  check: (field, at) => {
    checkMoney(field, at);
  },
  // Not on the field and not in a `unique` of the collection (ADR 0149, 0171).
  takesUnique: () => false,
  takesIndex: hasOneCurrency,
  isSearchable: false,
  isSortableAsWritten: hasOneCurrency,
  canBeTitle: () => true,
};
