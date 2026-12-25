
import type { InstallationRoles } from '../role-names.ts';
import type { Queryable } from '../queryable.ts';

// What the database really holds in `content` and `published`, read from
// the catalog (plan repository, ADR 0050). The comparison with a storage
// model is in compare-catalog.ts and needs no database.
//
// Everything is asked for by name and by number, never as text that depends
// on the session: no regclass output, whose form follows the search path.
// Role names are passed as values. The texts that PostgreSQL writes itself, the definition of a
// constraint, of an index and of a view, are shown to the reader, and only the
// definition of a CHECK and of a view is ever read back.
//
// The definition of a view is the one text here that follows the search
// path: PostgreSQL writes the table of a view with its schema only when
// the path does not hold that schema. So the table a view reads is never
// taken from that text. It is asked of pg_depend, by number: the relations
// the rules of the view depend on. The text gives the form and the names
// of the columns, which do not follow the path.

/** The schemas a storage model describes. */
export const STORAGE_SCHEMAS = ['content', 'published'] as const;

export interface CatalogColumn {
  readonly name: string;
  /** As `format_type` writes it: `text`, `timestamp(3) with time zone`, `character varying(20)`. */
  readonly type: string;
  readonly isNullable: boolean;
  /** The default as PostgreSQL writes it back, or null. */
  readonly default: string | null;
  /** An identity or a generated column, neither of which a storage model has. */
  readonly isComputed: boolean;
  /**
   * The collation the column is declared with, or null for that of the
   * database and for a type that has none. A collation of `pg_catalog` by
   * its name (`C`), any other with its schema (`public.mine`).
   */
  readonly collation: string | null;
}

export interface CatalogConstraint {
  readonly name: string;
  /** `p` primary key, `u` unique, `f` foreign key, `c` check, and whatever else there is. NOT NULL is not read: it is `isNullable` of the column. */
  readonly kind: string;
  /** As `pg_get_constraintdef` writes it. */
  readonly definition: string;
  /** Validated, enforced and not deferrable: what a constraint is unless someone asked otherwise. */
  readonly isPlain: boolean;
  readonly columns: readonly string[];
  /** For a foreign key. */
  readonly references: {
    readonly schema: string;
    readonly table: string;
    readonly columns: readonly string[];
    /** `a` no action, `r` restrict, `c` cascade, `n` set null, `d` set default. */
    readonly onDelete: string;
    readonly onUpdate: string;
    /** `s` simple, `f` full, `p` partial. */
    readonly match: string;
  } | null;
}

/** An index that no constraint owns. */
export interface CatalogIndex {
  readonly name: string;
  readonly isUnique: boolean;
  /**
   * Over plain columns, with the default operator classes of its method
   * and the collation of each column, valid, without a predicate, an
   * expression or included columns, and with NULLs distinct: what `CREATE
   * INDEX name ON table [USING method] (columns)` gives, in whatever order.
   */
  readonly isPlain: boolean;
  /** The access method as PostgreSQL names it: `btree`, `gin`, `hash`, and whatever else there is. */
  readonly method: string;
  /**
   * `ascending`: every column as PostgreSQL orders it when nothing is said.
   * `descendingNullsLast`: every column `DESC NULLS LAST`. `other`: anything
   * else, which no storage model has.
   */
  readonly order: 'ascending' | 'descendingNullsLast' | 'other';
  readonly columns: readonly string[];
  /** As `pg_get_indexdef` writes it. */
  readonly definition: string;
}

/** A rule of a relation (`pg_rewrite`). A view is one: `_RETURN`, on select, instead. */
export interface CatalogRule {
  readonly name: string;
  /** `1` select, `2` update, `3` insert, `4` delete. */
  readonly event: string;
  readonly isInstead: boolean;
}

/**
 * A privilege held by one of the roles a storage model grants to, or by
 * PUBLIC; on a view, by any role but its owner (`other`).
 */
export interface CatalogGrant {
  readonly grantee: 'admin' | 'delivery' | 'public' | 'other';
  /** The name of the role, or `PUBLIC`. */
  readonly role: string;
  /** As PostgreSQL names it: `SELECT`, `INSERT`, `TRUNCATE`, `MAINTAIN`. */
  readonly privilege: string;
  /** Set when the privilege is on one column only. */
  readonly column: string | null;
  /** WITH GRANT OPTION. */
  readonly isGrantable: boolean;
}

export interface CatalogRelation {
  readonly schema: string;
  readonly name: string;
  /** `r` table, `p` partitioned table, `v` view, `m` materialized view, `f` foreign table, `S` sequence. */
  readonly kind: string;
  /** A permanent table that is no partition and inherits from nothing. */
  readonly isPlain: boolean;
  /** The role it belongs to. */
  readonly owner: string;
  /** Whether that is the owner role of the installation. */
  readonly isOwnedByOwnerRole: boolean;
  /** Row security switched on, or forced. */
  readonly hasRowSecurity: boolean;
  /** Policies, whether or not row security is on. */
  readonly policies: readonly string[];
  /** Triggers that someone created. Those PostgreSQL keeps for foreign keys are not read. */
  readonly triggers: readonly string[];
  /** Every rule of the relation. A table has none; a view has the one that makes it a view. */
  readonly rules: readonly CatalogRule[];
  /** The options it was created or altered with (`reloptions`), as `name=value`. */
  readonly options: readonly string[];
  /** Of a view: what `pg_get_viewdef` writes. Null for everything else. */
  readonly viewDefinition: string | null;
  /**
   * Of a view: every relation its rules depend on but the view itself
   * (`pg_depend`), as `schema.name`, sorted. What the view reads, whatever
   * the search path of the session makes of its text. Empty for everything else.
   */
  readonly reads: readonly string[];
  /**
   * What the admin role, the delivery role and PUBLIC hold, on the relation
   * and on single columns. Grants on a table to other roles are not read
   * here: what a login user may reach is asked of the database by
   * `checkServerConnections`. **On a view every grant is read, whoever it
   * is for, but the owner's own** (ADR 0189): a view reads `content` as its
   * owner, so a grant on it gives whatever it returns.
   */
  readonly grants: readonly CatalogGrant[];
  /** Of a table, and of a view: there the columns it returns. */
  readonly columns: readonly CatalogColumn[];
  readonly constraints: readonly CatalogConstraint[];
  readonly indexes: readonly CatalogIndex[];
}

interface Owned {
  readonly schema: string;
  readonly table: string;
}

/**
 * Reads every relation of `content` and `published`, with the columns,
 * constraints and indexes of the tables.
 *
 * It changes nothing and needs no privilege beyond the connection: the
 * catalog is readable by every role. It runs on the connection and in the
 * transaction it is given, so the runner sees what its own migration did
 * before that is committed.
 *
 * Not read: functions, types and comments.
 *
 * @param roles the role names of the installation, from `cms.installation`.
 *   They are passed as values, never put into SQL.
 */
export async function readCatalog(
  client: Queryable,
  roles: InstallationRoles,
): Promise<CatalogRelation[]> {
  const schemas = [...STORAGE_SCHEMAS];
  const relations = await client.query<{
    schema: string;
    name: string;
    kind: string;
    isPlain: boolean;
    owner: string;
    hasRowSecurity: boolean;
    policies: string[];
    triggers: string[];
    options: string[];
    viewDefinition: string | null;
  }>(
    `select n.nspname::text as schema, c.relname::text as name, c.relkind::text as kind,
            (c.relkind = 'r' and c.relpersistence = 'p' and not c.relispartition
             and not exists (select 1 from pg_inherits h where h.inhrelid = c.oid or h.inhparent = c.oid)) as "isPlain",
            o.rolname::text as owner,
            (c.relrowsecurity or c.relforcerowsecurity) as "hasRowSecurity",
            array(select p.polname::text from pg_policy p where p.polrelid = c.oid order by 1) as policies,
            array(select t.tgname::text from pg_trigger t
                  where t.tgrelid = c.oid and not t.tgisinternal order by 1) as triggers,
            coalesce(c.reloptions, '{}')::text[] as options,
            case when c.relkind = 'v' then pg_get_viewdef(c.oid) end as "viewDefinition"
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
       join pg_roles o on o.oid = c.relowner
     where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
     order by 1, 2`,
    [schemas],
  );
  const rules = await client.query<CatalogRule & Owned>(
    `select n.nspname::text as schema, c.relname::text as "table", w.rulename::text as name,
            w.ev_type::text as event, w.is_instead as "isInstead"
     from pg_rewrite w
       join pg_class c on c.oid = w.ev_class
       join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = any($1)
     order by 1, 2, 3`,
    [schemas],
  );
  const reads = await client.query<{ read: string } & Owned>(
    `select distinct n.nspname::text as schema, c.relname::text as "table",
            rn.nspname::text || '.' || rc.relname::text as read
     from pg_rewrite w
       join pg_class c on c.oid = w.ev_class
       join pg_namespace n on n.oid = c.relnamespace
       join pg_depend d on d.classid = 'pg_catalog.pg_rewrite'::regclass and d.objid = w.oid
         and d.refclassid = 'pg_catalog.pg_class'::regclass and d.refobjid <> c.oid
       join pg_class rc on rc.oid = d.refobjid
       join pg_namespace rn on rn.oid = rc.relnamespace
     where n.nspname = any($1) and c.relkind = 'v'
     order by 1, 2, 3`,
    [schemas],
  );
  const columns = await client.query<CatalogColumn & Owned>(
    `select n.nspname::text as schema, c.relname::text as "table", a.attname::text as name,
            format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as "isNullable",
            pg_get_expr(d.adbin, d.adrelid) as "default",
            (a.attidentity <> '' or a.attgenerated <> '') as "isComputed",
            case when co.oid is null or co.collname = 'default' then null
                 when cn.nspname = 'pg_catalog' then co.collname::text
                 else cn.nspname::text || '.' || co.collname::text end as "collation"
     from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       left join pg_collation co on co.oid = a.attcollation
       left join pg_namespace cn on cn.oid = co.collnamespace
     where n.nspname = any($1) and c.relkind in ('r', 'p', 'v') and a.attnum > 0 and not a.attisdropped
     order by 1, 2, a.attnum`,
    [schemas],
  );
  const constraints = await client.query<
    Omit<CatalogConstraint, 'references'> &
      Owned & {
        referencedSchema: string | null;
        referencedTable: string | null;
        referencedColumns: string[];
        onDelete: string;
        onUpdate: string;
        match: string;
      }
  >(
    `select n.nspname::text as schema, c.relname::text as "table", k.conname::text as name,
            k.contype::text as kind, pg_get_constraintdef(k.oid) as definition,
            (k.convalidated and k.conenforced and not k.condeferrable) as "isPlain",
            array(select a.attname::text
                  from unnest(k.conkey) with ordinality as u(attnum, position)
                    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.attnum
                  order by u.position) as columns,
            fn.nspname::text as "referencedSchema", fc.relname::text as "referencedTable",
            array(select a.attname::text
                  from unnest(k.confkey) with ordinality as u(attnum, position)
                    join pg_attribute a on a.attrelid = k.confrelid and a.attnum = u.attnum
                  order by u.position) as "referencedColumns",
            k.confdeltype::text as "onDelete", k.confupdtype::text as "onUpdate",
            k.confmatchtype::text as match
     from pg_constraint k
       join pg_class c on c.oid = k.conrelid
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_class fc on fc.oid = k.confrelid
       left join pg_namespace fn on fn.oid = fc.relnamespace
     -- NOT NULL is a constraint with a name of its own since PostgreSQL 18,
     -- and the name does not follow a rename. It is read as the column's
     -- nullability instead.
     where n.nspname = any($1) and k.contype <> 'n'
     order by 1, 2, 3`,
    [schemas],
  );
  const indexes = await client.query<CatalogIndex & Owned>(
    `select n.nspname::text as schema, c.relname::text as "table", ic.relname::text as name,
            i.indisunique as "isUnique",
            (i.indisvalid and i.indisready and i.indislive
             and i.indpred is null and i.indexprs is null
             and not i.indnullsnotdistinct and i.indnkeyatts = i.indnatts
             and not exists (select 1 from unnest(i.indclass::oid[]) as o(id)
                               join pg_opclass op on op.oid = o.id where not op.opcdefault)
             -- The collation of each key is that of its column: an index
             -- that names another one compares in another way.
             and not exists (select 1
                             from unnest(i.indkey::int2[], i.indcollation::oid[]) as u(attnum, key_collation)
                               join pg_attribute a on a.attrelid = i.indrelid and a.attnum = u.attnum
                             where u.key_collation <> a.attcollation)) as "isPlain",
            am.amname::text as method,
            -- Per key: 1 is DESC, 2 is NULLS FIRST. 0 is ascending with empty
            -- values last, 1 is descending with empty values last.
            case when not exists (select 1 from unnest(i.indoption::int2[]) as o(flags) where o.flags <> 0)
                   then 'ascending'
                 when not exists (select 1 from unnest(i.indoption::int2[]) as o(flags) where o.flags <> 1)
                   then 'descendingNullsLast'
                 else 'other' end as "order",
            array(select a.attname::text
                  from unnest(i.indkey::int2[]) with ordinality as u(attnum, position)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = u.attnum
                  order by u.position) as columns,
            pg_get_indexdef(i.indexrelid) as definition
     from pg_index i
       join pg_class ic on ic.oid = i.indexrelid
       join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace
       join pg_am am on am.oid = ic.relam
     where n.nspname = any($1)
       -- The index of a primary key or a unique constraint is that constraint.
       and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid)
     order by 1, 2, 3`,
    [schemas],
  );

  // An ACL that was never touched is NULL and means the default: everything
  // for the owner and nothing for anyone else. Grantee 0 is PUBLIC.
  const grants = await client.query<CatalogGrant & Owned>(
    `select g.schema, g."table",
            case when g.grantee = 0 then 'public' when r.rolname = $2 then 'admin'
                 when r.rolname = $3 then 'delivery' else 'other' end as grantee,
            coalesce(r.rolname::text, 'PUBLIC') as role,
            g.privilege, g."column", g."isGrantable"
     from (
       select n.nspname::text as schema, c.relname::text as "table", null::text as "column",
              a.grantee, a.privilege_type::text as privilege, a.is_grantable as "isGrantable",
              (c.relkind = 'v' and a.grantee <> c.relowner) as "isOnView"
       from pg_class c join pg_namespace n on n.oid = c.relnamespace,
            aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) as a
       where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f')
       union all
       select n.nspname::text, c.relname::text, t.attname::text,
              a.grantee, a.privilege_type::text, a.is_grantable,
              (c.relkind = 'v' and a.grantee <> c.relowner)
       from pg_attribute t
         join pg_class c on c.oid = t.attrelid
         join pg_namespace n on n.oid = c.relnamespace,
            aclexplode(t.attacl) as a
       where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f')
         and t.attnum > 0 and not t.attisdropped and t.attacl is not null
     ) as g
       left join pg_roles r on r.oid = g.grantee
     -- On a view, every grant but the owner's own (ADR 0189).
     where g.grantee = 0 or r.rolname = $2 or r.rolname = $3 or g."isOnView"
     order by 1, 2, 3, 4, 5, 6 nulls first`,
    [schemas, roles.admin, roles.delivery],
  );

  const of = <Row extends Owned>(rows: readonly Row[], schema: string, table: string): Row[] =>
    rows.filter((row) => row.schema === schema && row.table === table);

  return relations.rows.map((relation) => ({
    schema: relation.schema,
    name: relation.name,
    kind: relation.kind,
    isPlain: relation.isPlain,
    owner: relation.owner,
    isOwnedByOwnerRole: relation.owner === roles.owner,
    hasRowSecurity: relation.hasRowSecurity,
    policies: relation.policies,
    triggers: relation.triggers,
    rules: of(rules.rows, relation.schema, relation.name).map((rule) => ({
      name: rule.name,
      event: rule.event,
      isInstead: rule.isInstead,
    })),
    options: relation.options,
    viewDefinition: relation.viewDefinition,
    reads: of(reads.rows, relation.schema, relation.name).map((row) => row.read),
    grants: of(grants.rows, relation.schema, relation.name).map((grant) => ({
      grantee: grant.grantee,
      role: grant.role,
      privilege: grant.privilege,
      column: grant.column,
      isGrantable: grant.isGrantable,
    })),
    columns: of(columns.rows, relation.schema, relation.name).map((column) => ({
      name: column.name,
      type: column.type,
      isNullable: column.isNullable,
      default: column.default,
      isComputed: column.isComputed,
      collation: column.collation,
    })),
    constraints: of(constraints.rows, relation.schema, relation.name).map((constraint) => ({
      name: constraint.name,
      kind: constraint.kind,
      definition: constraint.definition,
      isPlain: constraint.isPlain,
      columns: constraint.columns,
      references:
        constraint.referencedSchema === null || constraint.referencedTable === null
          ? null
          : {
              schema: constraint.referencedSchema,
              table: constraint.referencedTable,
              columns: constraint.referencedColumns,
              onDelete: constraint.onDelete,
              onUpdate: constraint.onUpdate,
              match: constraint.match,
            },
    })),
    indexes: of(indexes.rows, relation.schema, relation.name).map((index) => ({
      name: index.name,
      isUnique: index.isUnique,
      isPlain: index.isPlain,
      method: index.method,
      order: index.order,
      columns: index.columns,
      definition: index.definition,
    })),
  }));
}
