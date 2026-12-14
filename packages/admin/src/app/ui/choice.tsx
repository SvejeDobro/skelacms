import { useId } from 'react';

import styles from './choice.module.css';
import fieldStyles from './field.module.css';

export interface ChoiceOption {
  readonly value: string;
  /** What choosing it means, in a few words. */
  readonly label: string;
  /** What is chosen with it, shown as the text it is, lines kept. */
  readonly text?: string;
  /** The language of that text, when it is content and not a text of the interface (WCAG 3.1.2). */
  readonly textLang?: string;
}

export interface ChoiceProps {
  /** What is chosen, said to everyone: the legend of the group. */
  readonly label: string;
  /** Help under the legend. */
  readonly description?: string;
  /** The value of the chosen option, or nothing while none is chosen. */
  readonly value: string | undefined;
  readonly options: readonly ChoiceOption[];
  readonly onChange: (value: string) => void;
  /** What is wrong with the choice, one sentence each. */
  readonly problems?: readonly string[];
}

/**
 * One choice out of a few that each need a sentence, as the controls of
 * the platform: a group of radio buttons with a legend. The arrow keys
 * move between the options, as in every radio group.
 */
export function Choice({
  label,
  description,
  value,
  options,
  onChange,
  problems = [],
}: ChoiceProps) {
  const name = useId();
  const describedBy = useId();
  return (
    <fieldset
      className={styles['choice']}
      aria-invalid={problems.length > 0 ? true : undefined}
      aria-describedby={
        description === undefined && problems.length === 0 ? undefined : describedBy
      }
    >
      <legend className={styles['legend']}>{label}</legend>
      <div id={describedBy}>
        {description === undefined ? null : <p className={styles['description']}>{description}</p>}
        {problems.map((problem) => (
          <p key={problem} className={fieldStyles['problem']}>
            {problem}
          </p>
        ))}
      </div>
      {options.map((option) => (
        <label key={option.value} className={styles['option']}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => {
              onChange(option.value);
            }}
          />
          <span>
            {option.label}
            {option.text === undefined ? null : (
              <>
                {': '}
                <span className={styles['text']} lang={option.textLang}>
                  {option.text}
                </span>
              </>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
