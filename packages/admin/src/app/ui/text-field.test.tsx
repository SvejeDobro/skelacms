// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { TextField, type TextFieldProps } from './text-field.tsx';

afterEach(cleanup);

function Field(props: Partial<TextFieldProps>) {
  const [value, setValue] = useState('');
  return (
    <TextField
      label="Title"
      value={value}
      {...props}
      onChange={(next) => {
        setValue(next);
        props.onChange?.(next);
      }}
    />
  );
}

describe('TextField', () => {
  test('is a text box named by its label, and reports every change of its text', async () => {
    const onChange = vi.fn();
    render(<Field onChange={onChange} />);

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), 'tea');

    expect(onChange.mock.calls).toEqual([['t'], ['te'], ['tea']]);
  });

  test('of several lines is a text area', () => {
    render(<Field multiline />);

    expect(screen.getByRole('textbox', { name: 'Title' }).tagName).toBe('TEXTAREA');
  });

  test('its help is tied to it', () => {
    render(<Field description="3 / 120" />);

    expect(screen.getByRole('textbox', { description: '3 / 120' })).toBeDefined();
  });

  test('with problems it is marked invalid, and each problem is a sentence tied to it', () => {
    render(<Field problems={['Too long.', 'Not a text.']} />);

    const box = screen.getByRole('textbox', { description: 'Too long. Not a text.' });
    expect(box.getAttribute('aria-invalid')).toBe('true');
  });

  test('without problems it is not marked, and it never stops a form by itself', () => {
    render(<Field />);

    const box = screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' });
    expect(box.getAttribute('aria-invalid')).toBeNull();
    expect(box.required).toBe(false);
    expect(box.maxLength).toBe(-1);
  });

  // WCAG 3.1.2: content may be in another language than the page.
  test('says the language of its text when told, on the control and not on the label', () => {
    render(<Field lang="hr" />);
    render(<Field label="Notes" multiline lang="de-AT" />);
    render(<Field label="Plain" />);

    expect(screen.getByRole('textbox', { name: 'Title' }).getAttribute('lang')).toBe('hr');
    expect(screen.getByRole('textbox', { name: 'Notes' }).getAttribute('lang')).toBe('de-AT');
    expect(screen.getByRole('textbox', { name: 'Plain' }).hasAttribute('lang')).toBe(false);
    expect(screen.getByText('Title').closest('[lang]')).toBeNull();
  });

  test('a problem that is markup is shown as the text it is', () => {
    render(<Field problems={['<img src=x onerror=alert(1)>']} />);

    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeDefined();
    expect(document.querySelector('img')).toBeNull();
  });
});
