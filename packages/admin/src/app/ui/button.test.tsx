// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { Button } from './button.tsx';

afterEach(cleanup);

describe('Button', () => {
  test('is a button with its text as its name, and is pressed by pointer and by keyboard', async () => {
    const onPress = vi.fn();
    const user = userEvent.setup();
    render(<Button onPress={onPress}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });

    await user.click(button);
    await user.keyboard('{Enter}');
    await user.keyboard(' ');

    expect(onPress).toHaveBeenCalledTimes(3);
    expect(button.getAttribute('type')).toBe('button');
  });

  test('a disabled button is not pressed and says that it is disabled', async () => {
    const onPress = vi.fn();
    const user = userEvent.setup();
    render(
      <Button onPress={onPress} isDisabled>
        Save
      </Button>,
    );
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });

    await user.click(button);

    expect(onPress).not.toHaveBeenCalled();
    expect(button.disabled).toBe(true);
  });

  test('says which variant it is to its styles, and sends a form when it is told to', () => {
    render(
      <Button variant="primary" type="submit">
        Publish
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Publish' });

    expect(button.getAttribute('data-variant')).toBe('primary');
    expect(button.getAttribute('type')).toBe('submit');
  });
});
