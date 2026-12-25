// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';

import { CheckboxGroup } from './checkbox-group.tsx';

afterEach(cleanup);

const OPTIONS = [
  { value: 'a', label: 'First' },
  { value: 'b', label: 'Second' },
  { value: 'c', label: 'Third' },
];
/** The texts that describe an element, for a screen reader. */
const describedBy = (element: Element): string =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();

test('is a group with the name of its label, and a checkbox for each option, in order, with its state', () => {
  render(
    <CheckboxGroup label="Labels" values={['b']} options={OPTIONS} onChange={() => undefined} />,
  );

  const group = screen.getByRole('group', { name: 'Labels' });
  expect(group).toBeDefined();
  const boxes = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(boxes.map((box) => box.closest('label')?.textContent)).toEqual([
    'First',
    'Second',
    'Third',
  ]);
  expect(boxes.map((box) => box.checked)).toEqual([false, true, false]);
  expect(screen.getByRole('checkbox', { name: 'Second' })).toBe(boxes[1]);
});

test('the mark of a required field is words in the name of the group', () => {
  render(
    <CheckboxGroup
      label="Labels"
      requiredMark="required"
      values={[]}
      options={OPTIONS}
      onChange={() => undefined}
    />,
  );

  // The words of the label, as written: a test in the browser holds the name a screen reader says.
  const group = screen.getByRole('group');
  expect(document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
    'Labels (required)',
  );
});

test('checking and unchecking calls back with what is checked then', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<CheckboxGroup label="Labels" values={['b']} options={OPTIONS} onChange={onChange} />);

  await user.click(screen.getByRole('checkbox', { name: 'Third' }));
  expect(onChange).toHaveBeenLastCalledWith(['b', 'c']);
  await user.click(screen.getByRole('checkbox', { name: 'Second' }));
  expect(onChange).toHaveBeenLastCalledWith([]);
});

test('the keyboard: Tab goes to each checkbox, and Space checks it', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<CheckboxGroup label="Labels" values={[]} options={OPTIONS} onChange={onChange} />);

  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'First' }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Second' }));
  await user.keyboard(' ');
  expect(onChange).toHaveBeenLastCalledWith(['b']);
  await user.tab();
  await user.tab();
  // Nothing is trapped: past the last checkbox the focus leaves the group.
  expect(screen.getAllByRole('checkbox')).not.toContain(document.activeElement);
});

test('help and problems describe the group, every checkbox is invalid, and without a problem none is', () => {
  const { rerender } = render(
    <CheckboxGroup
      label="Labels"
      description="For the editors only."
      problems={['Wrong.', 'Also wrong.']}
      values={['a']}
      options={OPTIONS}
      onChange={() => undefined}
    />,
  );

  const group = screen.getByRole('group', { name: 'Labels' });
  expect(describedBy(group)).toContain('For the editors only.');
  expect(describedBy(group)).toContain('Wrong.');
  expect(describedBy(group)).toContain('Also wrong.');
  for (const box of screen.getAllByRole('checkbox')) {
    expect(box.getAttribute('aria-invalid')).toBe('true');
  }
  // The first invalid input is the first checkbox: where the form sends the focus.
  expect(document.querySelector('[aria-invalid="true"]')).toBe(
    screen.getByRole('checkbox', { name: 'First' }),
  );

  rerender(
    <CheckboxGroup label="Labels" values={['a']} options={OPTIONS} onChange={() => undefined} />,
  );
  expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
  expect(screen.getByRole('group', { name: 'Labels' }).getAttribute('aria-describedby')).toBeNull();
});
