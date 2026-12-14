// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { Button } from './button.tsx';
import { ConfirmDialog } from './confirm-dialog.tsx';

afterEach(cleanup);

function Asks({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        onPress={() => {
          setOpen(true);
        }}
      >
        Delete
      </Button>
      <ConfirmDialog
        isOpen={open}
        heading="Delete this?"
        text={'It cannot be undone. <b>Really</b>.'}
        confirm="Delete it"
        cancel="Keep it"
        onConfirm={() => {
          setOpen(false);
          onConfirm();
        }}
        onCancel={() => {
          setOpen(false);
          onCancel();
        }}
      />
    </>
  );
}

const ask = async () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(<Asks onConfirm={onConfirm} onCancel={onCancel} />);
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  return { onConfirm, onCancel, dialog: await screen.findByRole('alertdialog') };
};

describe('ConfirmDialog', () => {
  test('closed, it is not in the page', () => {
    render(<Asks onConfirm={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('is an alert dialog named by its question and described by its sentence', async () => {
    const { dialog } = await ask();

    expect(screen.getByRole('alertdialog', { name: 'Delete this?' })).toBe(dialog);
    const described = dialog.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe(
      'It cannot be undone. <b>Really</b>.',
    );
    // A text that is markup is shown as the text it is.
    expect(dialog.querySelector('b')).toBeNull();
  });

  test('focus enters the dialog, the answer that changes nothing comes first, and focus stays among the answers', async () => {
    const { dialog } = await ask();

    expect(document.activeElement).toBe(dialog);
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete it' }));
    await userEvent.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await userEvent.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  test('the page behind it is hidden from a screen reader', async () => {
    await ask();

    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  test('Escape is the answer that changes nothing, and focus returns to what was pressed', async () => {
    const { onConfirm, onCancel } = await ask();

    await userEvent.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
    });
  });

  test('a press outside the dialog answers nothing', async () => {
    const { onConfirm, onCancel, dialog } = await ask();

    await userEvent.click(document.body);

    expect(screen.getByRole('alertdialog')).toBe(dialog);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  test('each button gives its answer once', async () => {
    const first = await ask();
    await userEvent.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(first.onConfirm).toHaveBeenCalledTimes(1);
    expect(first.onCancel).not.toHaveBeenCalled();
    cleanup();

    const second = await ask();
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(second.onCancel).toHaveBeenCalledTimes(1);
    expect(second.onConfirm).not.toHaveBeenCalled();
  });
});
