import { sql, type Transaction } from 'kysely';

import { isIsoDate } from '../../schema/validation/identifiers.ts';
import { hasInstantForm } from '../instant.ts';
import { instantText } from '../instant-sql.ts';
import type { Tables } from '../database.ts';

/** What "now" is for one write (plan repository, ADR 0162). */
export interface Clock {
  /** The time of the transaction, as `_createdAt` of a document it creates: the same text. */
  readonly instant: string;
  /** The date at that moment in the time zone of the project. */
  readonly today: string;
}

/**
 * Asks the database what time it is, once, inside the transaction of a
 * write. The clock is the database's and so is the time zone data: "today"
 * is not computed in this process. The name of the zone is a value of the
 * statement, never part of it.
 *
 * `now()` is the time the transaction began, in microseconds; a
 * `timestamptz(3)` column rounds it. The cast rounds the same way, so the
 * instant here and `_created_at` of the same transaction are one text.
 */
export async function readClock(
  transaction: Transaction<Tables>,
  timeZone: string,
): Promise<Clock> {
  const result = await sql<{ instant: unknown; today: unknown }>`
    select ${instantText(sql`pg_catalog.now()::timestamptz(3)`)} as instant,
           pg_catalog.to_char((pg_catalog.now() AT TIME ZONE ${timeZone}::text)::date, 'YYYY-MM-DD') as today
  `.execute(transaction);
  const row = result.rows[0];
  if (
    row === undefined ||
    !hasInstantForm(row.instant) ||
    typeof row.today !== 'string' ||
    !isIsoDate(row.today)
  ) {
    throw new TypeError('The database did not say what time it is.');
  }
  return { instant: row.instant, today: row.today };
}
