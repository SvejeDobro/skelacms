// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { Choice, type ChoiceProps } from './choice.tsx';

afterEach(cleanup);

const OPTIONS = [
  { value: 'mine', label: 'Keep mine', text: 'My body.' },
  { value: 'theirs', label: 'Take theirs', text: '<b>Their</b> body.' },
];

function Group(props: Partial<ChoiceProps>) {
  const [value, setValue] = useState<string | undefined>(undefined);
  return (
    <Choice
      label="Body"
      options={OPTIONS}
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next);
        props.onChange?.(next);
      }}
    />
  );
}

describe('Choice', () => {
  test('is a group named by its legend, with nothing chosen until someone chooses', () => {
    render(<Group />);

    expect(screen.getByRole('group', { name: 'Body' })).toBeDefined();
    expect(screen.getAllByRole<HTMLInputElement>('radio').map((radio) => radio.checked)).toEqual([
      false,
      false,
    ]);
  });

  test('an option is named by what it means and what it holds, and reports its value', async () => {
    const onChange = vi.fn();
    render(<Group onChange={onChange} />);

    await userEvent.click(screen.getByRole('radio', { name: 'Keep mine: My body.' }));

    expect(onChange).toHaveBeenLastCalledWith('mine');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Keep mine/ }).checked).toBe(true);
  });

  test('the arrow keys move the choice, as in every radio group', async () => {
    const onChange = vi.fn();
    render(<Group onChange={onChange} />);

    await userEvent.click(screen.getByRole('radio', { name: /^Keep mine/ }));
    await userEvent.keyboard('{ArrowDown}');

    expect(onChange).toHaveBeenLastCalledWith('theirs');
  });

  test('its help and its problems are tied to the group, and with a problem it is marked invalid', () => {
    render(<Group description="It was: Leaves." problems={['Choose one of the two.']} />);

    const group = screen.getByRole('group', {
      name: 'Body',
      description: 'It was: Leaves. Choose one of the two.',
    });
    expect(group.getAttribute('aria-invalid')).toBe('true');
  });

  test('a text that is markup is shown as the text it is', () => {
    render(<Group />);

    expect(screen.getByText('<b>Their</b> body.')).toBeDefined();
    expect(document.querySelector('b')).toBeNull();
  });
});
