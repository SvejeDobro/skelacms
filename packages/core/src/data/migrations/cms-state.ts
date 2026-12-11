import type { Client } from 'pg';

// The schema cms before and after the SQL of a migration (plan repository,
// ADR 0050, 0052). A migration never changes cms: the bootstrap creates what
// is in it, and the runner adds its row to cms.migrations after its checks.
// This catches what ends up there by accident. It does not stop intent: a
// migration is code that runs as the owner.

/** What is in `cms`, as lines that can be compared. */
export interface CmsState {
  /** One line for the schema and for each relation, column, function, type and trigger, with owner and privileges. */
  readonly objects: readonly string[];
  /** The rows of `cms.installation`, as JSON text. */
  readonly installation: readonly string[];
  /** The rows of `cms.migrations`, as JSON text, in order of number. */
  readonly migrations: readonly string[];
}

const OBJECTS = `
  select 'the schema cms: owner ' || r.rolname || ', privileges ' || coalesce(n.nspacl::text, 'default') as line
  from pg_namespace n join pg_roles r on r.oid = n.nspowner
  where n.nspname = 'cms'
  union all
  select 'the relation cms.' || c.relname || ': kind ' || c.relkind::text || ', owner ' || r.rolname
         || ', privileges ' || coalesce(c.relacl::text, 'default')
         || ', row security ' || c.relrowsecurity::text || '/' || c.relforcerowsecurity::text
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_roles r on r.oid = c.relowner
  where n.nspname = 'cms'
  union all
  select 'the column cms.' || c.relname || '.' || a.attname || ': type ' || format_type(a.atttypid, a.atttypmod)
         || ', not null ' || a.attnotnull::text
         || ', default ' || coalesce(pg_get_expr(d.adbin, d.adrelid), 'none')
         || ', privileges ' || coalesce(a.attacl::text, 'default')
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where n.nspname = 'cms' and a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p', 'v', 'm', 'f')
  union all
  select 'the constraint ' || o.conname || ' on cms.' || c.relname || ': ' || pg_get_constraintdef(o.oid)
  from pg_constraint o
  join pg_class c on c.oid = o.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'cms'
  union all
  select 'the function cms.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || '): owner ' || r.rolname
         || ', privileges ' || coalesce(p.proacl::text, 'default')
         || ', security definer ' || p.prosecdef::text
         || ', body ' || md5(coalesce(p.prosrc, '') || coalesce(pg_get_function_sqlbody(p.oid), ''))
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  join pg_roles r on r.oid = p.proowner
  where n.nspname = 'cms'
  union all
  select 'the type cms.' || t.typname || ': owner ' || r.rolname || ', privileges ' || coalesce(t.typacl::text, 'default')
  from pg_type t
  join pg_namespace n on n.oid = t.typnamespace
  join pg_roles r on r.oid = t.typowner
  -- A table brings a row type and an array type of its own; the table is listed.
  where n.nspname = 'cms' and t.typrelid = 0
    and not exists (select 1 from pg_type e where e.oid = t.typelem and e.typrelid <> 0)
  union all
  select 'the trigger ' || g.tgname || ' on cms.' || c.relname || ': enabled ' || g.tgenabled::text
  from pg_trigger g
  join pg_class c on c.oid = g.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'cms' and not g.tgisinternal
  union all
  select 'the policy ' || l.polname || ' on cms.' || c.relname
  from pg_policy l
  join pg_class c on c.oid = l.polrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'cms'
  order by 1`;

/** Reads the state of `cms`. The caller acts as the owner role. */
export async function readCmsState(client: Client): Promise<CmsState> {
  const lines = async (sql: string): Promise<string[]> =>
    (await client.query<{ line: string }>(sql)).rows.map((row) => row.line);
  return {
    objects: await lines(OBJECTS),
    installation: await lines(
      'select to_jsonb(i)::text as line from cms.installation i order by 1',
    ),
    migrations: await lines(
      'select to_jsonb(m)::text as line from cms.migrations m order by m.number, 1',
    ),
  };
}

const same = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((line, index) => line === right[index]);

/**
 * What changed in `cms`, as sentences. Empty when nothing did.
 *
 * The rows of the two tables are not repeated: `cms.installation` holds
 * names that were data until they were checked, and a message is no place
 * for them.
 */
export function cmsStateDifferences(before: CmsState, after: CmsState): string[] {
  const was = new Set(before.objects);
  const is = new Set(after.objects);
  const differences = [
    ...after.objects.filter((line) => !was.has(line)).map((line) => `new or changed: ${line}`),
    ...before.objects.filter((line) => !is.has(line)).map((line) => `gone or changed: ${line}`),
  ];
  if (!same(before.installation, after.installation)) {
    differences.push('the content of cms.installation was changed');
  }
  if (!same(before.migrations, after.migrations)) {
    differences.push('the content of cms.migrations was changed');
  }
  return differences;
}
