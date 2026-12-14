import { useId } from 'react';

import fieldStyles from './field.module.css';
import styles from './picker.module.css';

export interface PickerOption {
  readonly value: string;
  readonly label: string;
}

export interface PickerProps {
  /** What is chosen, said to everyone: a visible label. */
  readonly label: string;
  readonly value: string;
  readonly options: readonly PickerOption[];
  /** Called with the value of the option that was chosen. */
  readonly onChange: (value: string) => void;
  /** Said beside the label, in words. It stops nothing. */
  readonly requiredMark?: string;
  /** What is wrong with the choice, one sentence each. */
  readonly problems?: readonly string[];
}

/**
 * One choice out of a few, as the control of the platform: a `select`
 * with its label. For a handful of options that are all short texts.
 */
export function Picker({
  label,
  value,
  options,
  onChange,
  requiredMark,
  problems = [],
}: PickerProps) {
  const id = useId();
  const problemsId = useId();
  return (
    <div className={styles['picker']}>
      <label className={styles['label']} htmlFor={id}>
        {label}
        {requiredMark === undefined ? null : (
          <span className={fieldStyles['required']}>{` (${requiredMark})`}</span>
        )}
      </label>
      <select
        className={styles['select']}
        id={id}
        value={value}
        aria-invalid={problems.length > 0 ? true : undefined}
        aria-describedby={problems.length > 0 ? problemsId : undefined}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {problems.length === 0 ? null : (
        <div id={problemsId}>
          {problems.map((problem) => (
            <p key={problem} className={fieldStyles['problem']}>
              {problem}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
