// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DateTimeField } from './date-time-field.tsx';
import { type UiLanguage, UiProvider } from './ui-provider.tsx';

afterEach(cleanup);

function Field({
  start,
  timeZone = 'Europe/Zagreb',
  language = 'en',
  onChange,
  problems,
  saved,
}: {
  start: string;
  saved?: string;
  timeZone?: string;
  language?: UiLanguage;
  onChange?: (value: string) => void;
  problems?: readonly string[];
}) {
  const [value, setValue] = useState(start);
  return (
    <UiProvider language={language}>
      <DateTimeField
        label="Starts"
        value={value}
        timeZone={timeZone}
        {...(saved === undefined ? {} : { saved })}
        zoneHint={(offset) =>
          offset === undefined ? `Zone ${timeZone}.` : `Zone ${timeZone}, ${offset}.`
        }
        missingHint={(typed, saved) => `${typed} does not exist; ${saved} will be saved.`}
        {...(problems === undefined ? {} : { problems })}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
      />
    </UiProvider>
  );
}

const part = (name: RegExp): HTMLElement => screen.getByRole('spinbutton', { name });
const parts = (): (string | null)[] =>
  screen.getAllByRole('spinbutton').map((one) => one.textContent);
/** The text that describes the control, for a screen reader. */
const described = (): string =>
  (screen.getByRole('group').getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

/** Types a number into a part that is focused, from nothing. */
const type = async (name: RegExp, digits: string): Promise<void> => {
  await userEvent.click(part(name));
  await userEvent.keyboard(digits);
};

describe('DateTimeField', () => {
  test('shows an instant as the local time of the zone, to the second, on 24 hours', () => {
    render(<Field start="2026-12-14T21:30:05.000Z" />);

    // 21:30:05 in UTC is 22:30:05 in Zagreb in winter.
    expect(parts()).toEqual(['12', '14', '2026', '22', '30', '05']);
    expect(described()).toContain('Zone Europe/Zagreb.');
  });

  test('the order of the date is that of the language of the interface, and the zone stays the same', () => {
    render(<Field start="2026-12-14T21:30:05.000Z" language="hr" />);

    expect(parts().slice(0, 2)).toEqual(['14', '12']);
    expect(parts().slice(3)).toEqual(['22', '30', '05']);
  });

  test('another zone shows another time for the same instant', () => {
    render(<Field start="2026-12-14T21:30:05.000Z" timeZone="UTC" />);

    expect(parts().slice(3)).toEqual(['21', '30', '05']);
  });

  test('reports a change as an instant in the form of the API, with .000', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-14T21:30:05.123Z" onChange={onChange} />);

    await userEvent.click(part(/^minute/));
    await userEvent.keyboard('{ArrowUp}');

    expect(onChange).toHaveBeenLastCalledWith('2026-12-14T21:31:05.000Z');
  });

  test('a value nobody changed is never reported: it keeps the milliseconds it came with', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-14T21:30:05.123Z" onChange={onChange} />);

    await userEvent.click(part(/^minute/));
    await userEvent.keyboard('{ArrowUp}{ArrowDown}');
    await userEvent.tab();
    await userEvent.tab();

    // Up was a change, and down came back to the same second: the last word is the value as it came.
    expect(onChange.mock.calls.map(([value]) => value as string)).toEqual([
      '2026-12-14T21:31:05.000Z',
      '2026-12-14T21:30:05.000Z',
    ]);
  });

  test('focus moving through an untouched value reports nothing', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-14T21:30:05.123Z" onChange={onChange} />);

    await userEvent.click(part(/^month/));
    for (let step = 0; step < 7; step += 1) await userEvent.tab();

    expect(onChange).not.toHaveBeenCalled();
  });

  // Summer time begins in Zagreb on 29 March 2026: 02:00 becomes 03:00.
  test('a time that does not exist stays on the screen as typed, and the field says what is saved', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-03-29T00:30:00.000Z" onChange={onChange} />);
    expect(parts().slice(3)).toEqual(['01', '30', '00']);

    await userEvent.click(part(/^hour/));
    await userEvent.keyboard('{ArrowUp}');

    // 03:30 local, which is 01:30 in UTC, is what the form holds.
    expect(onChange).toHaveBeenLastCalledWith('2026-03-29T01:30:00.000Z');
    expect(parts().slice(3)).toEqual(['02', '30', '00']);
    expect(described()).toContain('02:30 does not exist; 03:30 will be saved.');
    expect(described()).toContain('+02:00');
  });

  test('once the document is saved, the screen shows the time that was saved, and the sentence is gone', async () => {
    const view = render(
      <Field start="2026-03-29T00:30:00.000Z" saved="2026-03-29T00:30:00.000Z" />,
    );
    await userEvent.click(part(/^hour/));
    await userEvent.keyboard('{ArrowUp}');
    expect(parts().slice(3)).toEqual(['02', '30', '00']);

    // The save went through: the document now holds what the form held.
    view.rerender(<Field start="2026-03-29T00:30:00.000Z" saved="2026-03-29T01:30:00.000Z" />);

    expect(parts().slice(3)).toEqual(['03', '30', '00']);
    expect(described()).not.toContain('does not exist');
  });

  // The time that is skipped gives the instant the document already holds:
  // nothing changed for the form, and still the screen must not move it.
  test('a time that does not exist and gives the instant the document already holds is still not moved silently', async () => {
    const held = '2026-03-29T01:30:00.000Z';
    render(<Field start={held} saved={held} />);
    expect(parts().slice(3)).toEqual(['03', '30', '00']);

    await userEvent.click(part(/^hour/));
    await userEvent.keyboard('{ArrowDown}');

    expect(parts().slice(3)).toEqual(['02', '30', '00']);
    expect(described()).toContain('02:30 does not exist; 03:30 will be saved.');
  });

  test('the sentence goes away once the time is one that exists', async () => {
    render(<Field start="2026-03-29T00:30:00.000Z" />);

    await userEvent.click(part(/^hour/));
    await userEvent.keyboard('{ArrowUp}');
    expect(described()).toContain('does not exist');
    await userEvent.keyboard('{ArrowUp}');

    expect(parts().slice(3)).toEqual(['03', '30', '00']);
    expect(described()).not.toContain('does not exist');
  });

  // Summer time ends in Zagreb on 25 October 2026: 03:00 becomes 02:00.
  test('a time that occurs twice is the first of the two, and the offset is shown', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-10-25T10:00:00.000Z" onChange={onChange} />);
    expect(described()).toContain('Zone Europe/Zagreb, +01:00.');

    await type(/^hour/, '02');

    expect(onChange).toHaveBeenLastCalledWith('2026-10-25T00:00:00.000Z');
    expect(described()).toContain('Zone Europe/Zagreb, +02:00.');
  });

  test('the second of two equal times, written through the API, is shown with its offset and left as it is', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-10-25T01:30:00.000Z" onChange={onChange} />);

    expect(parts().slice(3)).toEqual(['02', '30', '00']);
    expect(described()).toContain('+01:00');
    await userEvent.click(part(/^month/));
    for (let step = 0; step < 7; step += 1) await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
  });

  test('on a day with one offset no offset is shown', () => {
    render(<Field start="2026-12-14T21:30:05.000Z" />);

    expect(described()).not.toMatch(/[+-]\d\d:\d\d/);
  });

  // The library reports nothing while a part is missing: it holds the time
  // it had. A form that kept that time would save one the editor does not see.
  test('with only some parts typed, it reports those parts and the gaps: a text that is no instant', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-14T21:30:05.000Z" onChange={onChange} />);

    await userEvent.click(part(/^minute/));
    await userEvent.keyboard('{Backspace}{Backspace}');

    expect(onChange).toHaveBeenLastCalledWith('2026-12-14T22::05');
  });

  test('typed from nothing, it reports gaps until it is whole', async () => {
    const onChange = vi.fn();
    render(<Field start="" onChange={onChange} />);

    await type(/^month/, '12');
    expect(onChange).toHaveBeenLastCalledWith('-12-T::');
    await userEvent.keyboard('14' + '2026' + '22' + '30');
    expect(onChange).toHaveBeenLastCalledWith('2026-12-14T22:30:');
    await userEvent.keyboard('05');

    expect(onChange).toHaveBeenLastCalledWith('2026-12-14T21:30:05.000Z');
  });

  test('with every part emptied, it reports the empty text', async () => {
    const onChange = vi.fn();
    render(<Field start="2026-12-14T21:30:05.000Z" onChange={onChange} />);

    for (const name of [/^month/, /^day/, /^year/, /^hour/, /^minute/, /^second/]) {
      await userEvent.click(part(name));
      await userEvent.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}');
    }

    expect(onChange).toHaveBeenLastCalledWith('');
  });

  test('with problems it is marked invalid, and each problem is a sentence', () => {
    render(<Field start="2026-12-14T21:30:05.000Z" problems={['Too late.', 'Not a time.']} />);

    expect(screen.getByText('Too late.')).toBeDefined();
    expect(screen.getByText('Not a time.')).toBeDefined();
    expect(screen.getByRole('group', { name: 'Starts' })).toBeDefined();
    expect(
      screen.getAllByRole('spinbutton').every((one) => one.getAttribute('aria-invalid') === 'true'),
    ).toBe(true);
  });
});
