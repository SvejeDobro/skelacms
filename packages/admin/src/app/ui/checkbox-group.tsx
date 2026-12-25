import {
  CheckboxButton,
  CheckboxField,
  CheckboxGroup as AriaCheckboxGroup,
  FieldError,
  Label,
  Text,
} from 'react-aria-components';

import styles from './checkbox-group.module.css';
import fieldStyles from './field.module.css';

export interface CheckboxOption {
  readonly value: string;
  readonly label: string;
}

export interface CheckboxGroupProps {
  /** What is chosen, said to everyone: the name of the group. */
  readonly label: string;
  /** The values of the options that are checked. */
  readonly values: readonly string[];
  /** One checkbox each, in this order. */
  readonly options: readonly CheckboxOption[];
  /** Called with the values that are checked after a change, in the order they were checked. */
  readonly onChange: (values: string[]) => void;
  /** Said beside the label, in words. It stops nothing: the server judges a save. */
  readonly requiredMark?: string;
  /** Help under the label, tied to the group for a screen reader. */
  readonly description?: string;
  /** What is wrong with the choice, one sentence each. With any, every checkbox is marked invalid. */
  readonly problems?: readonly string[];
}

/**
 * Any number of a few options: a group of checkboxes under one label
 * (plan repository, ADR 0184). A screen reader says the name of the group
 * on entering it, with its help and its problems, then each option as a
 * checkbox with its state. Tab moves to each checkbox and Space checks
 * and unchecks; nothing is trapped.
 */
export function CheckboxGroup({
  label,
  values,
  options,
  onChange,
  requiredMark,
  description,
  problems = [],
}: CheckboxGroupProps) {
  return (
    <AriaCheckboxGroup
      className={styles['group'] ?? ''}
      value={[...values]}
      onChange={onChange}
      isInvalid={problems.length > 0}
    >
      <Label className={styles['label'] ?? ''}>
        {label}
        {requiredMark === undefined ? null : (
          <span className={fieldStyles['required']}>{` (${requiredMark})`}</span>
        )}
      </Label>
      {description === undefined ? null : (
        <Text slot="description" className={fieldStyles['description'] ?? ''}>
          {description}
        </Text>
      )}
      <FieldError>
        {problems.map((problem) => (
          <p key={problem} className={fieldStyles['problem']}>
            {problem}
          </p>
        ))}
      </FieldError>
      {options.map((option) => (
        <CheckboxField key={option.value} value={option.value}>
          <CheckboxButton className={styles['option'] ?? ''}>
            <span className={styles['box']} aria-hidden="true" />
            {option.label}
          </CheckboxButton>
        </CheckboxField>
      ))}
    </AriaCheckboxGroup>
  );
}
