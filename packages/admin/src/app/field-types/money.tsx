import type { CurrencyDescription } from '@skelacms/sdk';
import { useState } from 'react';

import { COUNT, CURRENCY, EXAMPLE } from '../texts/texts.ts';
import { FieldGroup } from '../ui/field-group.tsx';
import { Picker } from '../ui/picker.tsx';
import { TextField } from '../ui/text-field.tsx';

import { decimalSignOf, withSignsExchanged } from './decimal.tsx';
import type { ControlProps, FormPart } from './form-part.ts';
import { divided, joined, toMainUnits, toSmallestUnit } from './money-text.ts';

type Field = ControlProps<'money'>['field'];

/** A currency of the field by its code, or nothing: only an own code of the list is one. */
const currencyOf = (field: Field, code: string): CurrencyDescription | undefined =>
  field.currencies.find((currency) => currency.code === code);

/** What the form holds, as the value a save sends, or why it is none. */
function read(typed: string, field: Field) {
  const { amount, currency } = divided(typed);
  const known = currencyOf(field, currency);
  // The control offers the currencies of the field only; another code is the server's to refuse.
  if (known === undefined) return { fault: undefined };
  const result = toSmallestUnit(amount, known.decimals);
  return 'fault' in result ? result : { value: { amount: result.amount, currency } };
}

// Two inputs under one label (plan repository, ADR 0172). **An editor
// types the amount in main units and the API takes the smallest unit:**
// this control is the one place that turns one into the other, on the
// text, by the decimals the server sent with the field (ADR 0169). The
// amount is typed by the rule of a decimal (ADR 0166): the decimal sign of
// the language of the interface, no grouping, nothing guessed.
//
// The form keeps one text for the field, as it does for every type: the
// amount as typed, with a point, and the code ("21.50 EUR"). An empty
// amount is "no value", whatever the choice of currency shows, so the
// choice made over an empty amount lives in the control until there is an
// amount to go with it.
function MoneyControl({ field, shared, texts, language }: ControlProps<'money'>) {
  const { value, onChange, label, requiredMark, problems } = shared;
  const [first] = field.currencies;
  const held = value === '' ? undefined : divided(value);
  // A new document offers the first currency of the field.
  const [chosenWhileEmpty, setChosenWhileEmpty] = useState(first?.code ?? '');
  const code = held?.currency ?? chosenWhileEmpty;
  const currency = currencyOf(field, code);
  const sign = decimalSignOf(language);
  const hints = [
    ...(field.private ? [texts.privateField] : []),
    ...(currency === undefined
      ? []
      : [
          currency.decimals === 0
            ? texts.decimalWholeHint
            : texts.decimalHint
                .replace(EXAMPLE, () => withSignsExchanged('2.5', sign))
                .replace(COUNT, () => String(currency.decimals)),
        ]),
  ];
  return (
    <FieldGroup
      label={label}
      {...(requiredMark === undefined ? {} : { requiredMark })}
      {...(hints.length === 0 ? {} : { description: hints.join(' ') })}
    >
      <TextField
        label={
          field.currencies.length === 1
            ? texts.moneyAmountIn.replace(CURRENCY, () => code)
            : texts.moneyAmount
        }
        value={withSignsExchanged(held?.amount ?? '', sign)}
        onChange={(typed) => {
          // The typed amount as it is; whether it is one, a save says.
          onChange(typed === '' ? '' : joined(withSignsExchanged(typed, sign), code));
        }}
        numeric="decimal"
        // At the input focus can go to. Which part a problem of the server
        // is about is not told apart yet.
        problems={problems}
      />
      {field.currencies.length === 1 ? null : (
        <Picker
          label={texts.moneyCurrency}
          value={code}
          options={field.currencies.map((one) => ({ value: one.code, label: one.code }))}
          // The typed amount stays as it is and is judged again by the
          // decimals of the new currency: nothing is converted.
          onChange={(chosen) => {
            setChosenWhileEmpty(chosen);
            if (held !== undefined) onChange(joined(held.amount, chosen));
          }}
        />
      )}
    </FieldGroup>
  );
}

export const moneyForm: FormPart<'money'> = {
  control: (props) => <MoneyControl {...props} />,
  // The amount and the code, never `Intl` in the currency style: its
  // symbols and decimals follow the browser, not the server.
  shown: (_field, value, _label, _texts, _moment, language) => {
    const { amount, currency } = divided(value);
    return joined(withSignsExchanged(amount, decimalSignOf(language)), currency);
  },
  // With exactly the decimals of the currency. A value in a currency the
  // field does not say is shown as no value: its decimals are not known
  // here, and a guess would show a price a power of ten off.
  asTyped: (value, field) => {
    if (typeof value !== 'object' || value === null) return '';
    const { amount, currency } = value as {
      readonly amount?: unknown;
      readonly currency?: unknown;
    };
    if (typeof amount !== 'string' || typeof currency !== 'string') return '';
    const known = currencyOf(field, currency);
    const main = known === undefined ? undefined : toMainUnits(amount, known.decimals);
    return main === undefined ? '' : joined(main, currency);
  },
  // The object the API takes. What is no amount is stopped before a save
  // (`notSendable`); if it ever came here, it goes as it was typed, and
  // the server refuses a text where it takes an object.
  asSent: (typed, field) => {
    const result = read(typed, field);
    return 'value' in result ? result.value : typed;
  },
  // A wrong guess here would be saved as another price, so the browser
  // stops the save itself (ADR 0166, 0172): the other decimal sign,
  // grouping, more decimals than the currency has, an amount past the
  // largest there is.
  notSendable: (typed, field) => {
    const result = read(typed, field);
    return 'value' in result ? undefined : result.fault;
  },
  ruleOf: (rule) => (rule === 'format' ? 'formatDecimal' : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
