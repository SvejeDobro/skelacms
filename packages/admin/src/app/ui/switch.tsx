import { useId } from 'react';

import fieldStyles from './field.module.css';
import styles from './switch.module.css';

export interface SwitchProps {
  /** What is switched, said to everyone: a visible label. */
  readonly label: string;
  /** On or off. A switch has no third state: use a `Picker` where "not set" must be said. */
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
  /** Said beside the label, in words. It stops nothing. */
  readonly requiredMark?: string;
  /** Help under the switch. */
  readonly description?: string;
  /** What is wrong with the value, one sentence each. */
  readonly problems?: readonly string[];
}

/**
 * Yes or no, as the control of the platform: a checkbox that says it is a
 * switch, with its label. Space turns it, as every checkbox.
 */
export function Switch({
  label,
  on,
  onChange,
  requiredMark,
  description,
  problems = [],
}: SwitchProps) {
  const id = useId();
  const describedBy = useId();
  const isDescribed = description !== undefined || problems.length > 0;
  return (
    <div className={styles['switch']}>
      <div className={styles['row']}>
        <input
          className={styles['input']}
          id={id}
          type="checkbox"
          role="switch"
          checked={on}
          aria-invalid={problems.length > 0 ? true : undefined}
          aria-describedby={isDescribed ? describedBy : undefined}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        <label className={styles['label']} htmlFor={id}>
          {label}
          {requiredMark === undefined ? null : (
            <span className={fieldStyles['required']}>{` (${requiredMark})`}</span>
          )}
        </label>
      </div>
      {isDescribed ? (
        <div id={describedBy}>
          {description === undefined ? null : (
            <p className={fieldStyles['description']}>{description}</p>
          )}
          {problems.map((problem) => (
            <p key={problem} className={fieldStyles['problem']}>
              {problem}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
