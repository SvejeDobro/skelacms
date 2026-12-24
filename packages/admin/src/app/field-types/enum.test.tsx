// @vitest-environment jsdom
import type { FieldDescriptionByType } from '@skelacms/sdk';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';

import { en } from '../texts/en.ts';

import { enumForm } from './enum.tsx';

afterEach(cleanup);

const field = (isPrivate: boolean) =>
  ({
    name: 'kind',
    type: 'enum',
    required: false,
    localized: false,
    private: isPrivate,
    hasDefault: false,
    filterable: true,
    sortable: true,
    options: [{ value: 'small', label: { en: 'Small' } }],
  }) satisfies FieldDescriptionByType['enum'];

function describedBy(isPrivate: boolean): string | undefined {
  render(
    <>
      {enumForm.control({
        field: field(isPrivate),
        shared: {
          label: 'Kind',
          value: '',
          saved: '',
          onChange: () => undefined,
          problems: [],
          placed: [],
        },
        locale: 'en',
        timeZone: 'Europe/Zagreb',
        texts: en,
        language: 'en',
        label: (_text, name) => name,
        labelOfField: (name) => name,
      })}
    </>,
  );
  const control = screen.getByRole('combobox', { name: 'Kind' });
  return (
    document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent ??
    undefined
  );
}

test('a private choice says that it is for the editors only, tied to the control', () => {
  expect(describedBy(true)).toBe(en.privateField);
});

test('a choice that is not private says nothing of the kind', () => {
  expect(describedBy(false)).toBeUndefined();
  expect(screen.queryByText(en.privateField)).toBeNull();
});
