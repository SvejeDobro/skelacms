import type { CurrencyDescription } from '@skelacms/sdk';
import { useState } from 'react';

import { COUNT, CURRENCY, EXAMPLE } from '../texts/texts.ts';
import { FieldGroup } from '../ui/field-group.tsx';
import { Picker } from '../ui/picker.tsx';
import { TextField } from '../ui/text-field.tsx';

import { decimalSignOf, withSignsExchanged } from './decimal.tsx';
import type { ControlProps, FormPart, PlacedProblem } from './form-part.ts';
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
function MoneyControl({ field, shared, privateNote, texts, language }: ControlProps<'money'>) {
  const { value, onChange, label, requiredMark, placed } = shared;
  const [first] = field.currencies;
  const held = value === '' ? undefined : divided(value);
  // A new document offers the first currency of the field.
  const [chosenWhileEmpty, setChosenWhileEmpty] = useState(first?.code ?? '');
  const code = held?.currency ?? chosenWhileEmpty;
  const currency = currencyOf(field, code);
  const sign = decimalSignOf(language);
  // Each problem at the input of its part (ADR 0172); what is at no part
  // this control has an input for, at the group.
  const hasChoice = field.currencies.length > 1;
  const partOf = (problem: PlacedProblem): 'amount' | 'currency' | 'whole' =>
    problem.at[0] === 'amount'
      ? 'amount'
      : problem.at[0] === 'currency' && hasChoice
        ? 'currency'
        : 'whole';
  const said = (part: 'amount' | 'currency' | 'whole'): string[] =>
    placed.filter((problem) => partOf(problem) === part).map((problem) => problem.sentence);
  // The limits are amounts in the smallest unit; a field has them only
  // when its currencies agree in decimals (ADR 0169).
  const limit = (amount: string | undefined): string =>
    amount === undefined || currency === undefined
      ? '…'
      : withSignsExchanged(toMainUnits(amount, currency.decimals) ?? '…', sign);
  const hints = [
    ...(field.private ? [privateNote] : []),
    ...(currency === undefined
      ? []
      : [
          currency.decimals === 0
            ? texts.decimalWholeHint
            : texts.decimalHint
                .replace(EXAMPLE, () => withSignsExchanged('2.5', sign))
                .replace(COUNT, () => String(currency.decimals)),
          ...(field.min === undefined && field.max === undefined
            ? []
            : [`${limit(field.min)} – ${limit(field.max)}`]),
        ]),
  ];
  const ofWhole = said('whole');
  return (
    <FieldGroup
      label={label}
      {...(requiredMark === undefined ? {} : { requiredMark })}
      {...(hints.length === 0 ? {} : { description: hints.join(' ') })}
      problems={ofWhole}
    >
      {(groupProblems) => (
        <>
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
            problems={said('amount')}
            {...(groupProblems === undefined ? {} : { groupProblems })}
          />
          {!hasChoice ? null : (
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
              problems={said('currency')}
            />
          )}
        </>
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
    // Every fault the browser finds is of the amount: the currency is chosen from a list.
    if ('value' in result || result.fault === undefined) return undefined;
    return { rule: result.fault, at: ['amount'] };
  },
  ruleOf: (rule) => (rule === 'format' ? 'formatDecimal' : rule),
  isLanguage: false,
  madeFrom: () => undefined,
};
