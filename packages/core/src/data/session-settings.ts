import { SESSION_SETTINGS } from './parse-connection-string.ts';
import type { Queryable } from './queryable.ts';

/** A setting of a session that is not what every connection of ours is opened with. */
export interface SessionDifference {
  readonly name: keyof typeof SESSION_SETTINGS;
  /** What the session has. A setting of the server, not data: safe to say. */
  readonly found: string;
  readonly expected: string;
}

/**
 * What of the time zone and the date style of this session is not what
 * every connection of ours is opened with (plan repository, ADR 0160).
 * Asked of the session itself: what a role or a database sets does not
 * count, and a pooler that drops the options of a connection is found here.
 *
 * Everything that reads the catalog asks first, on the connection it reads
 * with: PostgreSQL prints the time of a `CHECK` in the zone and the style
 * of the session that asks, so under another setting a database that is
 * right would be reported as one that differs.
 */
export async function sessionDifferences(connection: Queryable): Promise<SessionDifference[]> {
  const result = await connection.query<{ zone: string; style: string }>(
    `select pg_catalog.current_setting('TimeZone') as zone, pg_catalog.current_setting('DateStyle') as style`,
    [],
  );
  const row = result.rows[0];
  const found = { TimeZone: row?.zone, DateStyle: row?.style };
  return (['TimeZone', 'DateStyle'] as const).flatMap((name) =>
    found[name] === SESSION_SETTINGS[name]
      ? []
      : [{ name, found: found[name] ?? '', expected: SESSION_SETTINGS[name] }],
  );
}
