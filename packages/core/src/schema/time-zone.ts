// Which names the time zone of a project may have (plan repository, ADR
// 0161). The rule is ours and closed: `Intl` knows too much (it takes
// "europe/zagreb", "CET" and "+01:00"), and what it answers for a name
// depends on the ICU of the Node that asks. The last word is the
// database's, at the start of a server.

/** The first part of a name. A zone outside these areas needs an ADR. */
export const TIME_ZONE_AREAS = [
  'Africa',
  'America',
  'Antarctica',
  'Arctic',
  'Asia',
  'Atlantic',
  'Australia',
  'Europe',
  'Indian',
  'Pacific',
] as const;

const PART = '[A-Za-z0-9_+-]+';
const NAME = new RegExp(`^(?:${TIME_ZONE_AREAS.join('|')})/${PART}(?:/${PART})?$`);
const LONGEST = 64;

export const TIME_ZONE_IN_WORDS =
  '"UTC", or the name of a place in the time zone database, such as "Europe/Zagreb"';

/**
 * Whether a value may be the `timeZone` of a project: "UTC", or
 * Area/Location (at most Area/Location/Sublocation) of an area on the
 * list, which `Intl` accepts. What `Intl` returns for it is not compared.
 */
export function isTimeZoneName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > LONGEST) return false;
  if (value !== 'UTC' && !NAME.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
