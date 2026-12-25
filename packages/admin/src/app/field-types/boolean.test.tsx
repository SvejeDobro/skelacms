// @vitest-environment jsdom
import type { FieldDescriptionByType } from '@skelacms/sdk';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { en } from '../texts/en.ts';

import { booleanForm } from './boolean.tsx';

afterEach(cleanup);

// The control of a boolean (plan repository, ADR 0147, 0155): a switch
// where "not set" cannot be meant, a choice of three everywhere else.

const field = (more: Partial<FieldDescriptionByType['boolean']> = {}) =>
  ({
    name: 'done',
    type: 'boolean',
    required: false,
    localized: false,
    private: false,
    hasDefault: false,
    filterable: true,
    sortable: true,
    ...more,
  }) satisfies FieldDescriptionByType['boolean'];

function show(
  described: FieldDescriptionByType['boolean'],
  value: string,
  saved: string,
  onChange: (value: string) => void = () => undefined,
): void {
  render(
    <>
      {booleanForm.control({
        field: described,
        shared: { label: 'Done', value, saved, onChange, placed: [] },
        privateNote: en.privateField,
        publicNote: undefined,
        locale: 'en',
        timeZone: 'Europe/Zagreb',
        texts: en,
        language: 'en',
        label: (_text, name) => name,
        labelOfField: (name) => name,
      })}
    </>,
  );
}

const optionsOf = (): string[] =>
  screen.getAllByRole<HTMLOptionElement>('option').map((option) => option.text);

describe.each([
  ['without a default', field()],
  ['with a default', field({ hasDefault: true })],
])('a field that is not required, %s', (_what, described) => {
  test.each(['', 'true', 'false'])(
    'is a choice of three, whatever the document holds ("%s"): "not set" is an answer the API allows',
    (saved) => {
      show(described, saved, saved);

      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Done' }).value).toBe(saved);
      expect(optionsOf()).toEqual(['Not set', 'Yes', 'No']);
    },
  );

  test('answers with the text the form keeps: "true", "false" and the empty text', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    show(described, 'true', 'true', onChange);
    const control = screen.getByRole('combobox', { name: 'Done' });

    await user.selectOptions(control, 'No');
    await user.selectOptions(control, 'Not set');

    expect(onChange.mock.calls).toEqual([['false'], ['']]);
  });
});

describe.each([
  ['required', field({ required: true })],
  ['required on every save', field({ required: 'always' })],
  ['required, with a default', field({ required: true, hasDefault: true })],
])('a field that is %s', (_what, described) => {
  test('is a choice of three while the document holds no value: a switch would say "no" before anyone answered', () => {
    show(described, '', '');

    expect(screen.queryByRole('switch')).toBeNull();
    expect(optionsOf()).toEqual(['Not set', 'Yes', 'No']);
  });

  test('stays a choice of three while the editor answers: the control does not change under their hands', () => {
    show(described, 'true', '');

    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Done' }).value).toBe('true');
  });

  test.each([
    ['true', true],
    ['false', false],
  ])('is a switch once the document holds "%s"', (saved, on) => {
    show(described, saved, saved);

    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Done' }).checked).toBe(on);
  });

  test('the switch answers with "true" and "false", never with the empty text', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    show(described, 'true', 'true', onChange);

    await user.click(screen.getByRole('switch', { name: 'Done' }));

    expect(onChange.mock.calls).toEqual([['false']]);
  });
});

test('a private field says so under either control', () => {
  show(field({ private: true, required: true }), 'true', 'true');
  expect(screen.getByText(en.privateField)).toBeDefined();
  cleanup();
  show(field({ private: true }), 'true', 'true');
  const choice = screen.getByRole('combobox', { name: 'Done' });
  expect(document.getElementById(choice.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    en.privateField,
  );
});
