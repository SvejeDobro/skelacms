import { type CalendarDate, parseDate } from '@internationalized/date';
import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react';
import {
  DateField as AriaDateField,
  DateFieldStateContext,
  DateInput,
  DateSegment,
  FieldError,
  Label,
  Text,
} from 'react-aria-components';

import styles from './field.module.css';

export interface DateFieldProps {
  readonly label: string;
  /** A calendar date as `YYYY-MM-DD`, or the empty text for none. */
  readonly value: string;
  /**
   * Called with `YYYY-MM-DD`, and with the empty text when the field is
   * emptied. **While only some of its parts are typed, it is called with
   * those parts and gaps between them (`2026-12-`): a text that is no
   * date.** So a form never holds a date the screen does not show.
   */
  readonly onChange: (value: string) => void;
  readonly requiredMark?: string;
  /** A standing hint under the field, tied to it for a screen reader. */
  readonly description?: string;
  readonly problems?: readonly string[];
}

/** The date a text stands for, or none: for a text that is no date, and for the empty one. */
function dateOf(value: string): CalendarDate | null {
  try {
    return parseDate(value);
  } catch {
    return null;
  }
}

const PARTS = ['year', 'month', 'day'] as const;

/**
 * Tells when the parts on the screen are no whole date. The library
 * reports a whole date or an empty field and nothing in between: while a
 * part is missing it goes on holding the date it had, or none. A form
 * would then save a date the screen does not show.
 */
function Gaps({
  value,
  onGaps,
}: {
  readonly value: string;
  readonly onGaps: (typed: string) => void;
}) {
  const state = useContext(DateFieldStateContext);
  const parts = PARTS.map((type) => state?.segments.find((segment) => segment.type === type));
  const typed = parts.map((part) =>
    part === undefined || part.isPlaceholder ? '' : part.text.padStart(2, '0'),
  );
  const gaps = typed.some((part) => part === '') && typed.some((part) => part !== '');
  const text = gaps ? typed.join('-') : undefined;
  const report = useEffectEvent(onGaps);
  // Also when the value was changed under the parts, as the library does when focus leaves them.
  useEffect(() => {
    if (text !== undefined && text !== value) report(text);
  }, [text, value]);
  return null;
}

/**
 * A calendar date, typed part by part in the order the language of the
 * interface writes a date (`UiProvider`). What goes in and out is the
 * text the API takes, never a date object of the library.
 */
export function DateField({
  label,
  value,
  onChange,
  requiredMark,
  description,
  problems = [],
}: DateFieldProps) {
  // The library takes a date that is another object for another date, and
  // shows it in place of what is being typed. So the object is the same
  // for the same text, and while the text has gaps (`between`) the
  // library goes on getting the object it had.
  const date = useMemo(() => dateOf(value), [value]);
  const between = date === null && value !== '';
  const [held, setHeld] = useState(date);
  if (!between && held !== date) setHeld(date);

  return (
    <AriaDateField
      className={styles['field'] ?? ''}
      value={between ? held : date}
      onChange={(next) => {
        onChange(next === null ? '' : next.toString());
      }}
      isInvalid={problems.length > 0}
    >
      <Label className={styles['label'] ?? ''}>
        {label}
        {requiredMark === undefined ? null : (
          <span className={styles['required']}>{` (${requiredMark})`}</span>
        )}
      </Label>
      <DateInput className={`${styles['input'] ?? ''} ${styles['date'] ?? ''}`}>
        {(segment) => <DateSegment className={styles['segment'] ?? ''} segment={segment} />}
      </DateInput>
      <Gaps value={value} onGaps={onChange} />
      {description === undefined ? null : (
        <Text slot="description" className={styles['description'] ?? ''}>
          {description}
        </Text>
      )}
      <FieldError>
        {problems.map((problem) => (
          <p key={problem} className={styles['problem']}>
            {problem}
          </p>
        ))}
      </FieldError>
    </AriaDateField>
  );
}
