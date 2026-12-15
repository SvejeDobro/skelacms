import { type Expression, type RawBuilder, sql } from 'kysely';

/**
 * A time of the database as the text of an instant. **The database formats
 * it, never the driver** (#32), and every time that leaves the data layer
 * leaves through here, so two of them that are the same moment are the same
 * text. `MS` cuts what is below a millisecond: a time that is not from a
 * `timestamptz(3)` column is cast to that type first, which rounds as the
 * column does.
 */
export function instantText<Value extends string | null = string>(
  time: Expression<unknown>,
): RawBuilder<Value> {
  return sql<Value>`pg_catalog.to_char(${time} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}
