// @vitest-environment jsdom
import type { FieldDescriptionByType } from '@skelacms/sdk';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { en } from '../texts/en.ts';

import { enumForm } from './enum.tsx';
import type { PlacedProblem } from './form-part.ts';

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
          placed: [],
        },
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

describe('an enum with "multiple" (ADR 0184)', () => {
  const list = (more: Partial<FieldDescriptionByType['enum']> = {}) =>
    ({
      name: 'labels',
      type: 'enum',
      multiple: true,
      required: false,
      localized: false,
      private: false,
      hasDefault: false,
      filterable: true,
      sortable: false,
      options: [
        { value: 'a', label: { en: 'First' } },
        { value: 'b', label: { en: 'Second' } },
        { value: 'c', label: { en: 'Third' } },
      ],
      ...more,
    }) as FieldDescriptionByType['enum'];
  const label = (text: Readonly<Record<string, string>> | undefined, name: string): string =>
    text?.['en'] ?? name;

  function show(
    value: string,
    more: {
      field?: FieldDescriptionByType['enum'];
      saved?: string;
      placed?: readonly PlacedProblem[];
      requiredMark?: string;
    } = {},
  ) {
    const onChange = vi.fn();
    render(
      <>
        {enumForm.control({
          field: more.field ?? list(),
          shared: {
            label: 'Labels',
            value,
            saved: more.saved ?? value,
            onChange,
            placed: more.placed ?? [],
            ...(more.requiredMark === undefined ? {} : { requiredMark: more.requiredMark }),
          },
          privateNote: en.privateField,
          publicNote: undefined,
          locale: 'en',
          timeZone: 'Europe/Zagreb',
          texts: en,
          language: 'en',
          label,
          labelOfField: (name) => name,
        })}
      </>,
    );
    return onChange;
  }
  const boxes = (): [string, boolean][] =>
    screen
      .getAllByRole<HTMLInputElement>('checkbox')
      .map((box) => [box.closest('label')?.textContent ?? '', box.checked]);
  const description = (): string =>
    (screen.getByRole('group').getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();

  test('is a group of checkboxes named by the label, one for each option in the order of the definition, and no entry for "not chosen"', () => {
    show('["a","c"]');

    expect(screen.getByRole('group', { name: 'Labels' })).toBeDefined();
    expect(boxes()).toEqual([
      ['First', true],
      ['Second', false],
      ['Third', true],
    ]);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(en.notChosen)).toBeNull();
  });

  test('with no value nothing is checked, and a required one says so in the name of the group', () => {
    show('', { requiredMark: en.required });

    expect(boxes().map(([, checked]) => checked)).toEqual([false, false, false]);
    const group = screen.getByRole('group');
    expect(document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
      `Labels (${en.required})`,
    );
  });

  test('a private one says that it is for the editors only, tied to the group', () => {
    show('', { field: list({ private: true }) });
    expect(description()).toBe(en.privateField);
  });

  test('what the form keeps after a change is the checked options in the order of the definition, whatever the order of the checking', async () => {
    const user = userEvent.setup();
    const onChange = show('["c"]');

    await user.click(screen.getByRole('checkbox', { name: 'First' }));
    expect(onChange).toHaveBeenLastCalledWith('["a","c"]');
  });

  test('unchecking the last one leaves the empty text: no value', async () => {
    const user = userEvent.setup();
    const onChange = show('["b"]');

    await user.click(screen.getByRole('checkbox', { name: 'Second' }));
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  test('an element the description does not know is one more checkbox, checked, with the value as its label, and it is kept after the known ones', async () => {
    const user = userEvent.setup();
    // The description is out of date: it lacks the option "c" that the document holds.
    const stale = list({ options: [{ value: 'a', label: { en: 'First' } }, { value: 'b' }] });
    const onChange = show('["a","c"]', { field: stale });

    expect(boxes()).toEqual([
      ['First', true],
      ['b', false],
      ['c', true],
    ]);
    await user.click(screen.getByRole('checkbox', { name: 'b' }));
    expect(onChange).toHaveBeenLastCalledWith('["a","b","c"]');
  });

  test('an unknown element that was unchecked stays on the page, so that it can be checked again', () => {
    const stale = list({ options: [{ value: 'a' }, { value: 'b' }] });
    show('["a"]', { field: stale, saved: '["a","c"]' });

    expect(boxes()).toEqual([
      ['a', true],
      ['b', false],
      ['c', false],
    ]);
  });

  test('a problem at a position is said at the group and names the option at that position of what was sent; one of the whole value is said as it is', () => {
    show('["a","c"]', {
      placed: [
        { at: [1], sentence: 'Not a choice.' },
        { at: [], sentence: 'Wrong as a whole.' },
        { at: [7], sentence: 'Out of the list.' },
      ],
    });

    expect(description()).toContain('Third: Not a choice.');
    expect(description()).toContain('Wrong as a whole.');
    expect(description()).toContain('Out of the list.');
    expect(description()).not.toContain(': Out of the list.');
    // The focus of the form goes to the first invalid input: the first checkbox.
    expect(document.querySelector('[aria-invalid="true"]')).toBe(
      screen.getByRole('checkbox', { name: 'First' }),
    );
  });

  test('where a value is only shown, it is the labels of its options, joined as the language joins a list', () => {
    const moment = (instant: string): string => instant;
    expect(enumForm.shown(list(), '["a","c"]', label, en, moment, 'en')).toBe('First and Third');
    expect(enumForm.shown(list(), '["a","b","c"]', label, en, moment, 'hr')).toBe(
      'First, Second i Third',
    );
    expect(enumForm.shown(list(), '["a","gone"]', label, en, moment, 'en')).toBe('First and gone');
  });

  test('the form keeps a list in one order, so that a list nobody touched is the same text whatever order the server holds', () => {
    expect(enumForm.asTyped(['c', 'a'], list())).toBe('["a","c"]');
    expect(enumForm.asTyped(['a', 'c'], list())).toBe('["a","c"]');
    // What is no list is shown as no value.
    expect(enumForm.asTyped('a', list())).toBe('a');
    expect(enumForm.asTyped(5, list())).toBe('');
  });

  test('a save sends a list, and for an enum of one value the text', () => {
    expect(enumForm.asSent('["a","c"]', list())).toEqual(['a', 'c']);
    expect(enumForm.asSent('a', list({ multiple: undefined } as never))).toBe('a');
  });

  test('the rules of a list that the admin has sentences for', () => {
    expect(enumForm.ruleOf('duplicate')).toBe('listDuplicate');
    expect(enumForm.ruleOf('maxItems')).toBe('listMaxItems');
    expect(enumForm.ruleOf('option')).toBe('option');
    expect(en.problems).toHaveProperty('listDuplicate');
  });
});
