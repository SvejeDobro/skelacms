import { type ReactNode, useId } from 'react';

import styles from './choice.module.css';
import fieldStyles from './field.module.css';

export interface FieldGroupProps {
  /** What the inputs together are, said to everyone: the legend of the group. */
  readonly label: string;
  /** Said beside the legend, in words. It stops nothing. */
  readonly requiredMark?: string;
  /** Help under the legend, tied to the group for a screen reader. */
  readonly description?: string;
  /** The inputs, each with a label of its own. */
  readonly children: ReactNode;
}

/**
 * Several inputs that are one value, under one label: a group with a
 * legend, as the platform has one. A screen reader says the legend when
 * focus enters the group, and then the label of the input. What is wrong
 * with the value is said at an input, which focus can go to; the group
 * itself is never marked invalid.
 */
export function FieldGroup({ label, requiredMark, description, children }: FieldGroupProps) {
  const describedBy = useId();
  return (
    <fieldset
      className={styles['choice']}
      aria-describedby={description === undefined ? undefined : describedBy}
    >
      <legend className={styles['legend']}>
        {label}
        {requiredMark === undefined ? null : (
          <span className={fieldStyles['required']}>{` (${requiredMark})`}</span>
        )}
      </legend>
      {description === undefined ? null : (
        <p id={describedBy} className={styles['description']}>
          {description}
        </p>
      )}
      {children}
    </fieldset>
  );
}
