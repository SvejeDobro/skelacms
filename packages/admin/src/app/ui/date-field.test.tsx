// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DateField } from './date-field.tsx';
import { type UiLanguage, UiProvider } from './ui-provider.tsx';

afterEach(cleanup);

function Field({
  start,
  language = 'en',
  onChange,
  problems,
}: {
  start: string;
  language?: UiLanguage;
  onChange?: (value: string) => void;
  problems?: readonly string[];
}) {
  const [value, setValue] = useState(start);
  return (
    <UiProvider language={language}>
      <DateField
        label="Published on"
        value={value}
        {...(problems === undefined ? {} : { problems })}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
      />
    </UiProvider>
  );
}

const parts = (): (string | null)[] =>
  screen.getAllByRole('spinbutton').map((part) => part.textContent);

describe('DateField', () => {
  test('shows a date in the order of the language of the interface', () => {
    render(<Field start="2026-12-24" />);
    expect(parts()).toEqual(['12', '24', '2026']);
    cleanup();

    render(<Field start="2026-12-24" language="hr" />);
    expect(parts().slice(0, 2)).toEqual(['24', '12']);
  });

  test('reports a change as the text the API takes', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-24" onChange={onChange} />);

    await userEvent.click(screen.getByRole('spinbutton', { name: /^day/ }));
    await userEvent.keyboard('{ArrowUp}');

    expect(onChange).toHaveBeenLastCalledWith('2026-12-25');
  });

  // The library reports nothing while a part is missing: it holds the date
  // it had. A form that kept that date would save one the editor does not see.
  test('with only some parts typed, it reports those parts and the gaps: a text that is no date', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-24" onChange={onChange} />);

    await userEvent.click(screen.getByRole('spinbutton', { name: /^day/ }));
    await userEvent.keyboard('{Backspace}{Backspace}');

    expect(parts()).toEqual(['12', 'dd', '2026']);
    expect(onChange).toHaveBeenLastCalledWith('2026-12-');

    // The parts typed so far stay, and the gap can be filled.
    await userEvent.keyboard('31');
    expect(parts()).toEqual(['12', '31', '2026']);
    expect(onChange).toHaveBeenLastCalledWith('2026-12-31');
  });

  test('the gaps are still reported, and the parts still shown, after focus left the field', async () => {
    const onChange = vi.fn();
    render(
      <>
        <Field start="2026-12-24" onChange={onChange} />
        <button type="button">Elsewhere</button>
      </>,
    );

    await userEvent.click(screen.getByRole('spinbutton', { name: /^day/ }));
    await userEvent.keyboard('{Backspace}{Backspace}');
    await userEvent.click(screen.getByRole('button', { name: 'Elsewhere' }));

    expect(parts()).toEqual(['12', 'dd', '2026']);
    expect(onChange).toHaveBeenLastCalledWith('2026-12-');
  });

  test('typed from nothing, it reports gaps until it is whole', async () => {
    const onChange = vi.fn();
    render(<Field start="" onChange={onChange} />);

    await userEvent.click(screen.getByRole('spinbutton', { name: /^month/ }));
    await userEvent.keyboard('12');
    expect(onChange).toHaveBeenLastCalledWith('-12-');
    await userEvent.keyboard('24');
    expect(onChange).toHaveBeenLastCalledWith('-12-24');
    await userEvent.keyboard('2026');

    expect(onChange).toHaveBeenLastCalledWith('2026-12-24');
  });

  test('with every part emptied, it reports the empty text', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-24" onChange={onChange} />);

    for (const part of [/^day/, /^month/, /^year/]) {
      await userEvent.click(screen.getByRole('spinbutton', { name: part }));
      await userEvent.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}');
    }

    expect(parts()).toEqual(['mm', 'dd', 'yyyy']);
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  test.each([[''], ['not a date'], ['2026-02-30'], ['2026-12-24T10:00:00Z']])(
    'a text that is no calendar date (%j) is shown as no date, and nothing is thrown',
    (start) => {
      render(<Field start={start} />);

      expect(parts()).toEqual(['mm', 'dd', 'yyyy']);
    },
  );

  test('with problems it is marked invalid, and each problem is a sentence', () => {
    render(<Field start="2026-12-24" problems={['Not a date of the calendar.']} />);

    expect(screen.getByText('Not a date of the calendar.')).toBeDefined();
    expect(screen.getByRole('group', { name: 'Published on' })).toBeDefined();
    expect(
      screen
        .getAllByRole('spinbutton')
        .every((part) => part.getAttribute('aria-invalid') === 'true'),
    ).toBe(true);
  });
});
