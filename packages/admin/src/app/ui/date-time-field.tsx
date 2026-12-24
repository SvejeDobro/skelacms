import type { CalendarDateTime } from '@internationalized/date';
import { useMemo, useState } from 'react';
import {
  DateField as AriaDateField,
  DateInput,
  DateSegment,
  FieldError,
  Label,
  Text,
} from 'react-aria-components';

import styles from './field.module.css';
import { clockOf, instantOf, localOf, offsetOnAChangingDay } from './local-time.ts';
import { Gaps } from './typed-parts.tsx';

export interface DateTimeFieldProps {
  readonly label: string;
  /** An instant as the API carries one (`2026-12-14T21:30:00.000Z`), or the empty text for none. */
  readonly value: string;
  /**
   * Called with an instant in the form of the API, and with the empty text
   * when the field is emptied. **While only some of its parts are typed, it
   * is called with those parts and gaps between them: a text that is no
   * instant.** So a form never holds a time the screen does not show.
   */
  readonly onChange: (value: string) => void;
  /**
   * The value the document was loaded with, or last saved as. When it
   * changes, what was typed has been saved or replaced, and the screen
   * shows the value as it is.
   */
  readonly saved?: string;
  /** The time zone the time is shown and typed in. One the browser knows. */
  readonly timeZone: string;
  /** The sentence that names the zone, and the offset of the value on a day that has two. */
  readonly zoneHint: (offset: string | undefined) => string;
  /** The sentence for a time that does not exist on its day: what was typed, and what is saved. */
  readonly missingHint: (typed: string, saved: string) => string;
  readonly requiredMark?: string;
  /** A standing hint under the field, tied to it for a screen reader. */
  readonly description?: string;
  readonly problems?: readonly string[];
}

const PARTS = ['year', 'month', 'day', 'hour', 'minute', 'second'] as const;

/** The parts that are typed, with gaps: the form of an instant with holes, which is no instant. */
const withGaps = (typed: readonly string[]): string =>
  `${typed.slice(0, 3).join('-')}T${typed.slice(3).join(':')}`;

/**
 * A moment, typed part by part to the second as a local time of one time
 * zone, on a clock of 24 hours (plan repository, ADR 0163). What goes in
 * and out is the text the API takes, never a date object of the library:
 * a value that is not touched goes out as it came, milliseconds included.
 *
 * - A time the zone skips when summer time begins is not moved silently:
 *   the screen keeps what was typed, and the hint says that it does not
 *   exist and which time is saved.
 * - A time that occurs twice when summer time ends is the first of the
 *   two, and on such a day the hint shows the offset of the value.
 */
export function DateTimeField({
  label,
  value,
  onChange,
  saved = '',
  timeZone,
  zoneHint,
  missingHint,
  requiredMark,
  description,
  problems = [],
}: DateTimeFieldProps) {
  // The library takes a time that is another object for another time, and
  // shows it in place of what is being typed. So the object is the same
  // for the same text.
  const ofValue = useMemo(() => localOf(value, timeZone) ?? null, [value, timeZone]);
  // What was typed stands on the screen while the value is the instant it
  // gave: a time that does not exist stays as it was typed. It stands until
  // the document is saved or loaded again; then the screen shows the time
  // that was saved.
  const [typing, setTyping] = useState<{
    readonly local: CalendarDateTime;
    readonly saved: string;
  } | null>(null);
  const typed = typing !== null && typing.saved === saved ? typing.local : null;
  const given = useMemo(
    () => (typed === null ? undefined : instantOf(typed, timeZone)),
    [typed, timeZone],
  );
  const shown = given?.instant === value ? typed : ofValue;
  // While the text has gaps the library goes on getting the object it had.
  const between = ofValue === null && value !== '';
  const [held, setHeld] = useState(shown);
  if (!between && held !== shown) setHeld(shown);

  const hints = [
    ...(description === undefined ? [] : [description]),
    zoneHint(offsetOnAChangingDay(value, timeZone)),
    ...(given?.instant === value && given.moved && typed !== null
      ? [missingHint(clockOf(typed), clockOf(given.saved))]
      : []),
  ];

  return (
    <AriaDateField
      className={styles['field'] ?? ''}
      value={between ? held : shown}
      granularity="second"
      hourCycle={24}
      onChange={(next) => {
        if (next === null) {
          setTyping(null);
          onChange('');
          return;
        }
        const whole = next.set({ millisecond: 0 });
        // The same time to the second: nothing was typed, and the value
        // keeps the milliseconds it came with.
        if (shown?.set({ millisecond: 0 }).compare(whole) === 0) return;
        setTyping({ local: whole, saved });
        onChange(instantOf(whole, timeZone).instant);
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
      <Gaps parts={PARTS} write={withGaps} value={value} onGaps={onChange} />
      <Text slot="description" className={styles['description'] ?? ''}>
        {hints.join(' ')}
      </Text>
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
