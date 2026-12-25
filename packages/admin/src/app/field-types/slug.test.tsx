// @vitest-environment jsdom
import type { FieldDescriptionByType } from '@skelacms/sdk';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';

import { en } from '../texts/en.ts';
import { hr } from '../texts/hr.ts';

import { slugForm } from './slug.tsx';

afterEach(cleanup);

const field = {
  name: 'code',
  type: 'slug',
  required: false,
  localized: false,
  private: false,
  hasDefault: false,
  filterable: true,
  sortable: true,
  from: 'name',
  maxLength: 200,
} satisfies FieldDescriptionByType['slug'];

function show(texts: typeof en, labelOfField: (name: string) => string): HTMLElement {
  const language = texts === en ? 'en' : 'hr';
  render(
    <>
      {slugForm.control({
        field,
        shared: {
          label: 'Code',
          value: '',
          saved: '',
          onChange: () => undefined,
          placed: [],
        },
        privateNote: texts.privateField,
        publicNote: undefined,
        locale: 'en',
        timeZone: 'Europe/Zagreb',
        texts,
        language,
        label: (_text, name) => name,
        labelOfField,
      })}
    </>,
  );
  const box = screen.getByRole('textbox', { name: 'Code' });
  const described = document.getElementById(box.getAttribute('aria-describedby') ?? '');
  if (described === null) throw new Error('The slug is described by nothing.');
  return described;
}

test('the hint names the field the slug is made from, by its label, and is tied to the control', () => {
  const asked: string[] = [];
  const hint = show(en, (name) => {
    asked.push(name);
    return 'Name';
  });

  expect(asked).toEqual(['name']);
  expect(hint.textContent).toBe(
    'Lowercase letters, digits and hyphens. Left empty in a new document, it is made from the field "Name".',
  );
});

test('in Croatian too', () => {
  expect(show(hr, () => 'Naziv').textContent).toContain('nastaje iz polja „Naziv”.');
});

test('a label is written as it is, whatever it holds: it is no pattern of a replacement', () => {
  expect(show(en, () => "$& $1 $'").textContent).toContain('from the field "$& $1 $\'".');
});

test('both languages have the place for the source, once', () => {
  for (const texts of [en, hr]) {
    expect(texts.slugHint.split('{source}').length).toBe(2);
  }
});
