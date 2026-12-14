import { useId } from 'react';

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
}

/**
 * One choice out of a few, as the control of the platform: a `select`
 * with its label. For a handful of options that are all short texts.
 */
export function Picker({ label, value, options, onChange }: PickerProps) {
  const id = useId();
  return (
    <div className={styles['picker']}>
      <label className={styles['label']} htmlFor={id}>
        {label}
      </label>
      <select
        className={styles['select']}
        id={id}
        value={value}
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
    </div>
  );
}
