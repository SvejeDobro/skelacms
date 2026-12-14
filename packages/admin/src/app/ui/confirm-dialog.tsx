import { useId } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';

import { Button } from './button.tsx';
import styles from './confirm-dialog.module.css';

export interface ConfirmDialogProps {
  /** The screen that asks decides when it is open; the dialog only reports the answer. */
  readonly isOpen: boolean;
  /** The question, as the name of the dialog. */
  readonly heading: string;
  /** What a yes does, in a sentence. A reader hears it with the name. */
  readonly text: string;
  /** What the button that says yes says: the action, not "OK". */
  readonly confirm: string;
  readonly cancel: string;
  readonly onConfirm: () => void;
  /** Also called for Escape. A press outside the dialog answers nothing. */
  readonly onCancel: () => void;
}

/**
 * A question that must be answered before anything else (plan repository,
 * ADR 0131, 0139): the page behind it cannot be reached, focus enters the
 * dialog itself, so that a reader says the question and its sentence before
 * any answer, the answer that changes nothing comes first, Escape is that
 * answer, and focus then returns to where it was. The behaviour is React
 * Aria's.
 */
export function ConfirmDialog({
  isOpen,
  heading,
  text,
  confirm,
  cancel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const described = useId();
  return (
    <ModalOverlay
      className={styles['overlay'] ?? ''}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <Modal className={styles['modal'] ?? ''}>
        <Dialog role="alertdialog" className={styles['dialog'] ?? ''} aria-describedby={described}>
          <Heading slot="title" className={styles['heading'] ?? ''}>
            {heading}
          </Heading>
          <p id={described}>{text}</p>
          <div className={styles['actions']}>
            <Button onPress={onCancel}>{cancel}</Button>
            <Button variant="primary" onPress={onConfirm}>
              {confirm}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
