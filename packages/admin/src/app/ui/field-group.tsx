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
  /** What is wrong with the value as a whole, one sentence each: with no input of its own to be said at. */
  readonly problems?: readonly string[];
  /**
   * The inputs, each with a label of its own. Called with the id of the
   * problems of the group, when there are any: the first input is given
   * it (`groupProblems`), so that focus has an invalid input to go to and
   * a screen reader reads the problems there.
   */
  readonly children: (problemsId: string | undefined) => ReactNode;
}

/**
 * Several inputs that are one value, under one label: a group with a
 * legend, as the platform has one. A screen reader says the legend when
 * focus enters the group, and then the label of the input.
 *
 * What is wrong with one part is said at the input of that part. What is
 * wrong with the value as a whole is written under the legend and ties to
 * the group, and to its first input: a group cannot take focus and has no
 * invalid state of its own, so the input carries both.
 */
export function FieldGroup({
  label,
  requiredMark,
  description,
  problems = [],
  children,
}: FieldGroupProps) {
  const descriptionId = useId();
  const problemsId = useId();
  const describedBy = [
    ...(description === undefined ? [] : [descriptionId]),
    ...(problems.length > 0 ? [problemsId] : []),
  ].join(' ');
  return (
    <fieldset
      className={styles['choice']}
      aria-describedby={describedBy === '' ? undefined : describedBy}
    >
      <legend className={styles['legend']}>
        {label}
        {requiredMark === undefined ? null : (
          <span className={fieldStyles['required']}>{` (${requiredMark})`}</span>
        )}
      </legend>
      {description === undefined ? null : (
        <p id={descriptionId} className={styles['description']}>
          {description}
        </p>
      )}
      {problems.length === 0 ? null : (
        <div id={problemsId}>
          {problems.map((problem) => (
            <p key={problem} className={fieldStyles['problem']}>
              {problem}
            </p>
          ))}
        </div>
      )}
      {children(problems.length > 0 ? problemsId : undefined)}
    </fieldset>
  );
}
