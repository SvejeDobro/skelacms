// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { SearchField } from './search-field.tsx';
import { type UiLanguage, UiProvider } from './ui-provider.tsx';

afterEach(cleanup);

function Field({
  language,
  onChange,
}: {
  language: UiLanguage;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState('');
  return (
    <UiProvider language={language}>
      <SearchField
        label={language === 'hr' ? 'Naslov' : 'Title'}
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
      />
    </UiProvider>
  );
}

describe('SearchField', () => {
  test('is a search box named by its label, and reports every change of its text', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Field language="en" onChange={onChange} />);

    await user.type(screen.getByRole('searchbox', { name: 'Title' }), 'tea');

    expect(onChange.mock.calls).toEqual([['t'], ['te'], ['tea']]);
  });

  test('its button empties it, and so does Escape', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Field language="en" onChange={onChange} />);
    const box = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Title' });

    await user.type(box, 'tea');
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(box.value).toBe('');

    await user.type(box, 'tea');
    await user.keyboard('{Escape}');
    expect(box.value).toBe('');
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  // The texts the component library brings follow the language of the
  // interface (ADR 0131, 0138). The build keeps English and Croatian only.
  test('in a Croatian interface the button the library names is named in Croatian', async () => {
    const user = userEvent.setup();
    render(<Field language="hr" />);

    await user.type(screen.getByRole('searchbox', { name: 'Naslov' }), 'čaj');

    expect(screen.getByRole('button', { name: 'Obriši pretragu' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });
});
