import { useContext, useEffect, useEffectEvent } from 'react';
import { DateFieldStateContext } from 'react-aria-components';

/** A part of a date or a time that an editor types. */
export type TypedPart = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second';

/**
 * Tells when the parts on the screen are no whole value. The library
 * reports a whole date or an empty field and nothing in between: while a
 * part is missing it goes on holding the value it had, or none. A form
 * would then save a value the screen does not show.
 *
 * Placed inside a date field of the library. `onGaps` is called with the
 * parts that are typed and gaps between them, as `write` joins them: a
 * text that is no value of the field.
 */
export function Gaps({
  parts,
  write,
  value,
  onGaps,
}: {
  readonly parts: readonly TypedPart[];
  /** Joins the typed parts, each two digits or more, or empty, in the order of `parts`. */
  readonly write: (typed: readonly string[]) => string;
  readonly value: string;
  readonly onGaps: (typed: string) => void;
}) {
  const state = useContext(DateFieldStateContext);
  const typed = parts
    .map((type) => state?.segments.find((segment) => segment.type === type))
    .map((part) => (part === undefined || part.isPlaceholder ? '' : part.text.padStart(2, '0')));
  const gaps = typed.some((part) => part === '') && typed.some((part) => part !== '');
  const text = gaps ? write(typed) : undefined;
  const report = useEffectEvent(onGaps);
  // Also when the value was changed under the parts, as the library does when focus leaves them.
  useEffect(() => {
    if (text !== undefined && text !== value) report(text);
  }, [text, value]);
  return null;
}
