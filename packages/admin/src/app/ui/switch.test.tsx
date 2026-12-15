// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { Switch } from './switch.tsx';

afterEach(cleanup);

describe('Switch', () => {
  test('is a switch with its label as its name, and says whether it is on', () => {
    render(<Switch label="Active" on onChange={() => undefined} />);
    const control = screen.getByRole<HTMLInputElement>('switch', { name: 'Active' });

    expect(control.checked).toBe(true);
    expect(control.getAttribute('aria-invalid')).toBeNull();
    expect(control.getAttribute('aria-describedby')).toBeNull();
  });

  test('is turned by pointer and by keyboard, and answers with what it becomes', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Switch label="Active" on={false} onChange={onChange} />);
    const control = screen.getByRole('switch', { name: 'Active' });

    await user.click(control);
    control.focus();
    await user.keyboard(' ');

    expect(onChange.mock.calls).toEqual([[true], [true]]);
  });

  test('the mark of a required field is part of its name, in words', () => {
    render(<Switch label="Active" on={false} onChange={() => undefined} requiredMark="required" />);

    // The label names the switch; a browser test holds the name as a screen reader hears it.
    const control = screen.getByRole<HTMLInputElement>('switch', { name: /^Active/ });
    expect(control.labels?.[0]?.textContent).toBe('Active (required)');
  });

  test('its help and its problems are tied to it, and a problem marks it invalid', () => {
    render(
      <Switch
        label="Active"
        on={false}
        onChange={() => undefined}
        description="Shown to nobody."
        problems={['This field must have a value.']}
      />,
    );
    const control = screen.getByRole('switch', { name: 'Active' });
    const described = document.getElementById(control.getAttribute('aria-describedby') ?? '');

    expect(control.getAttribute('aria-invalid')).toBe('true');
    expect(described?.textContent).toBe('Shown to nobody.This field must have a value.');
  });
});
