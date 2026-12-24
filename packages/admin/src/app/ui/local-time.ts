import {
  type CalendarDateTime,
  parseAbsolute,
  toCalendarDateTime,
  toZoned,
} from '@internationalized/date';

// A time as a clock on the wall of one time zone shows it, and the instant
// it stands for (plan repository, ADR 0163). The API carries instants in
// UTC; an editor types a local time of the project's zone. The conversion
// is the browser's, with its own time zone data.

/** The one form of an instant (ADR 0152). What else a text may be, the server says. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The local time of an instant in a zone, or none for a text that is no instant. */
export function localOf(instant: string, timeZone: string): CalendarDateTime | undefined {
  if (!INSTANT.test(instant)) return undefined;
  try {
    return toCalendarDateTime(parseAbsolute(instant, timeZone));
  } catch {
    return undefined;
  }
}

export interface Typed {
  /** The instant, in the form the API takes, with `.000`. */
  readonly instant: string;
  /**
   * The local time that instant is. The same as what was typed, except
   * for a time the zone skips when summer time begins: then the time one
   * shift later.
   */
  readonly saved: CalendarDateTime;
  /** Whether what was typed does not exist on that day. */
  readonly moved: boolean;
}

/**
 * The instant of a local time that was typed, to the second.
 *
 * A time that does not exist is moved forward by the shift, and `moved`
 * says so: the control tells the editor, it does not move it silently. A
 * time that occurs twice, when summer time ends, is the first of the two.
 */
export function instantOf(local: CalendarDateTime, timeZone: string): Typed {
  const typed = local.set({ millisecond: 0 });
  const zoned = toZoned(typed, timeZone, 'compatible');
  const saved = toCalendarDateTime(zoned);
  return { instant: zoned.toAbsoluteString(), saved, moved: saved.compare(typed) !== 0 };
}

/** An offset from UTC as it is written: `+02:00`, `-03:30`, `+00:00`. */
function written(milliseconds: number): string {
  const minutes = Math.round(Math.abs(milliseconds) / 60_000);
  const two = (part: number): string => String(part).padStart(2, '0');
  return `${milliseconds < 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/**
 * The offset of an instant in a zone, when the local day it falls on has
 * two offsets (the days summer time begins and ends), and none on every
 * other day: beside the value it tells which of two equal times this is.
 */
export function offsetOnAChangingDay(instant: string, timeZone: string): string | undefined {
  if (!INSTANT.test(instant)) return undefined;
  try {
    const zoned = parseAbsolute(instant, timeZone);
    const midnight = toCalendarDateTime(zoned).set({
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
    });
    const before = toZoned(midnight, timeZone, 'compatible').offset;
    const after = toZoned(midnight.add({ days: 1 }), timeZone, 'compatible').offset;
    return before === after ? undefined : written(zoned.offset);
  } catch {
    return undefined;
  }
}

/** The hour and the minute of a local time, and the second when it is not zero: `02:30`. */
export function clockOf(local: CalendarDateTime): string {
  const two = (part: number): string => String(part).padStart(2, '0');
  return `${two(local.hour)}:${two(local.minute)}${local.second === 0 ? '' : `:${two(local.second)}`}`;
}
