import { SLUG_PATTERN } from './migration-sql.ts';
import type { CatalogConstraint, CatalogIndex, CatalogRelation } from './read-catalog.ts';
import type { StorageView } from './storage-model.ts';
import type { ColumnDefault, StorageConstraint, StorageIndex, StorageModel, StorageTable } from './storage-model.ts';
import { compareText } from '../compare-text.ts';
import { compareDecimals, isDecimal, shortestDecimal } from '../decimal.ts';
import { isInstant } from '../instant.ts';
import { checkColumns, isNumericColumnType, type CheckRule, type ColumnType, type PlainColumnType } from './storage-column.ts';

// The comparison of a database with a storage model (plan repository, ADR
// 0050): the runner makes it before and after every migration, and the
// server at startup (prototype pull request 9).
//
// One rule above the others: WHAT CANNOT BE READ FOR CERTAIN IS A
// DIFFERENCE. A CHECK whose definition is not exactly one of the three forms
// we generate is reported, never taken for the same.
//
// Compared: tables, columns, types, collations, nullability, defaults,
// constraints, indexes with their order, and the grants to the admin role, the delivery role and PUBLIC.
//
// A view of the model is held whole (ADR 0189): its kind, its owner, that
// it has no option, its text read by a strict reader, the columns it
// returns, its one rule, and every grant on it, whoever it is for.
//
// Of four things a model has none, so there must be none: a table that
// belongs to another role than the owner role, a trigger, a rule, and row
// security or a policy. When the model gets row security (ADR 0034), "none" becomes
// "exactly these".
//
// Not compared: grants to other roles, which checkServerConnections asks
// the database about; functions and types; comments.

/** How format_type writes each type of a model. */
const TYPES: Readonly<Record<PlainColumnType, string>> = {
  uuid: 'uuid',
  text: 'text',
  date: 'date',
  integer: 'integer',
  bigint: 'bigint',
  boolean: 'boolean',
  'timestamptz(3)': 'timestamp(3) with time zone',
  jsonb: 'jsonb',
  'text[]': 'text[]',
};

/** A `numeric(10,2)` is written by format_type as the model writes it. */
const typeAsPrinted = (type: ColumnType): string => (isNumericColumnType(type) ? type : TYPES[type]);

/** How PostgreSQL writes each default of a model back, with and without the schema. */
const DEFAULTS: Readonly<Record<ColumnDefault, readonly string[]>> = {
  uuidv7: ['uuidv7()', 'pg_catalog.uuidv7()'],
};

const RELATION_KINDS: Readonly<Record<string, string>> = {
  r: 'a table',
  p: 'a partitioned table',
  v: 'a view',
  m: 'a materialized view',
  f: 'a foreign table',
  S: 'a sequence',
};

/** Reads a text from a position. The result is the value and the position after it. */
type Reader<Value> = (text: string, at: number) => { value: Value; end: number } | undefined;

/** An identifier as PostgreSQL writes one: bare, or quoted with a doubled quote inside. */
const readIdentifier: Reader<string> = (text, at) => {
  if (text[at] !== '"') {
    const bare = /^[a-z_][a-z0-9_$]*/.exec(text.slice(at))?.[0];
    return bare === undefined ? undefined : { value: bare, end: at + bare.length };
  }
  let value = '';
  for (let index = at + 1; index < text.length; index += 1) {
    if (text[index] !== '"') {
      value += text[index] ?? '';
    } else if (text[index + 1] === '"') {
      value += '"';
      index += 1;
    } else {
      return { value, end: index + 1 };
    }
  }
  return undefined;
};

/**
 * A string constant as PostgreSQL writes one: '...' with a doubled quote
 * inside, or E'...' when the value holds a backslash, which is then doubled
 * too. Any other escape is not read.
 */
const readString: Reader<string> = (text, at) => {
  const isEscaped = text[at] === 'E';
  const start = isEscaped ? at + 1 : at;
  if (text[start] !== "'") return undefined;
  let value = '';
  for (let index = start + 1; index < text.length; index += 1) {
    const character = text[index] ?? '';
    if (character === "'") {
      if (text[index + 1] !== "'") return { value, end: index + 1 };
      value += "'";
      index += 1;
    } else if (isEscaped && character === '\\') {
      if (text[index + 1] !== '\\') return undefined;
      value += '\\';
      index += 1;
    } else {
      value += character;
    }
  }
  return undefined;
};

/** A fixed piece of text at a position, or one of several. */
function skip(text: string, at: number, ...oneOf: string[]): number | undefined {
  const found = oneOf.find((piece) => text.startsWith(piece, at));
  return found === undefined ? undefined : at + found.length;
}

/**
 * The rule a CHECK enforces, read from the definition PostgreSQL gives
 * back, or undefined when it is not exactly one of the forms our SQL comes
 * back as. PostgreSQL stores the expression, not our text:
 *
 * - char_length("c") <= 200           is  CHECK ((char_length(c) <= 200))
 * - ("c" COLLATE "C") ~ 'pattern'      is  CHECK (((c COLLATE "C") ~ 'pattern'::text))
 * - "c" IN ('a', 'b')                  is  CHECK ((c = ANY (ARRAY['a'::text, 'b'::text])))
 * - "c" IN ('a')                       is  CHECK ((c = 'a'::text))
 * - "c" <> ''                          is  CHECK ((c <> ''::text))
 * - pg_catalog.jsonb_typeof("c") IN ('array', 'object')  is  CHECK ((jsonb_typeof(c) = ANY (ARRAY['array'::text, 'object'::text])))
 * - "c" <@ ARRAY['a', 'b']::text[]     is  CHECK ((c <@ ARRAY['a'::text, 'b'::text]))
 * - cardinality("c") > 0 AND array_ndims("c") = 1 AND array_lower("c", 1) = 1
 *                                      is  CHECK (((cardinality(c) > 0) AND (array_ndims(c) = 1) AND (array_lower(c, 1) = 1)))
 * - "c" >= 1 AND "c" <= 5              is  CHECK (((c >= 1) AND (c <= 5)))
 * - "c" >= -5                          is  CHECK ((c >= '-5'::integer))
 * - a limit of a bigint column past 32 bits is  '9007199254740991'::bigint
 * - ("a" IS NULL) = ("b" IS NULL)      is  CHECK (((a IS NULL) = (b IS NULL)))
 * - the same for three columns         is  CHECK ((((a IS NULL) = (b IS NULL)) AND ((a IS NULL) = (c IS NULL))))
 *
 * A function or a collation is written with its schema when something in
 * the search path hides it, so both spellings are read.
 */
export function readCheckDefinition(definition: string): CheckRule | undefined {
  const maxLength = (): CheckRule | undefined => {
    const open = skip(definition, 0, 'CHECK ((char_length(', 'CHECK ((pg_catalog.char_length(');
    const column = open === undefined ? undefined : readIdentifier(definition, open);
    const operator = column === undefined ? undefined : skip(definition, column.end, ') <= ');
    if (column === undefined || operator === undefined) return undefined;
    const digits = /^(0|[1-9][0-9]{0,15})\)\)$/.exec(definition.slice(operator))?.[1];
    if (digits === undefined || !Number.isSafeInteger(Number(digits))) return undefined;
    return { rule: 'maxLength', column: column.value, max: Number(digits) };
  };

  const slugFormat = (): CheckRule | undefined => {
    const open = skip(definition, 0, 'CHECK (((');
    const column = open === undefined ? undefined : readIdentifier(definition, open);
    const collation =
      column === undefined
        ? undefined
        : skip(definition, column.end, ' COLLATE "C") ~ ', ' COLLATE pg_catalog."C") ~ ');
    const pattern = collation === undefined ? undefined : readString(definition, collation);
    if (column === undefined || pattern === undefined) return undefined;
    if (pattern.value !== SLUG_PATTERN || definition.slice(pattern.end) !== '::text))') {
      return undefined;
    }
    return { rule: 'slugFormat', column: column.value };
  };

  const oneOf = (): CheckRule | undefined => {
    const open = skip(definition, 0, 'CHECK ((');
    const column = open === undefined ? undefined : readIdentifier(definition, open);
    if (column === undefined) return undefined;

    const single = skip(definition, column.end, ' = ');
    const only = single === undefined ? undefined : readString(definition, single);
    if (only !== undefined) {
      return definition.slice(only.end) === '::text))'
        ? { rule: 'oneOf', column: column.value, values: [only.value] }
        : undefined;
    }

    let at = skip(definition, column.end, ' = ANY (ARRAY[');
    const values: string[] = [];
    while (at !== undefined) {
      const value = readString(definition, at);
      const cast = value === undefined ? undefined : skip(definition, value.end, '::text');
      if (value === undefined || cast === undefined) return undefined;
      values.push(value.value);
      if (definition.slice(cast) === '])))') return { rule: 'oneOf', column: column.value, values };
      at = skip(definition, cast, ', ');
    }
    return undefined;
  };

  const listOf = (): CheckRule | undefined => {
    const open = skip(definition, 0, 'CHECK ((');
    const column = open === undefined ? undefined : readIdentifier(definition, open);
    let at = column === undefined ? undefined : skip(definition, column.end, ' <@ ARRAY[');
    const values: string[] = [];
    while (column !== undefined && at !== undefined) {
      const value = readString(definition, at);
      const cast = value === undefined ? undefined : skip(definition, value.end, '::text');
      if (value === undefined || cast === undefined) return undefined;
      values.push(value.value);
      if (definition.slice(cast) === ']))') return { rule: 'listOf', column: column.value, values };
      at = skip(definition, cast, ', ');
    }
    return undefined;
  };

  // The three terms, each on the same column, in the order they are written in:
  // a constraint that lacks one, or has one on another column, is not this rule.
  const listShape = (): CheckRule | undefined => {
    const term = (at: number | undefined, ...opens: string[]) => {
      const open = at === undefined ? undefined : skip(definition, at, ...opens);
      return open === undefined ? undefined : readIdentifier(definition, open);
    };
    const first = term(0, 'CHECK (((cardinality(', 'CHECK (((pg_catalog.cardinality(');
    const second = term(
      first === undefined ? undefined : skip(definition, first.end, ') > 0) AND ('),
      'array_ndims(',
      'pg_catalog.array_ndims(',
    );
    const third = term(
      second === undefined ? undefined : skip(definition, second.end, ') = 1) AND ('),
      'array_lower(',
      'pg_catalog.array_lower(',
    );
    if (first === undefined || second === undefined || third === undefined) return undefined;
    if (second.value !== first.value || third.value !== first.value) return undefined;
    return definition.slice(third.end) === ', 1) = 1)))'
      ? { rule: 'listShape', column: first.value }
      : undefined;
  };

  const notEmpty = (): CheckRule | undefined => {
    const open = skip(definition, 0, 'CHECK ((');
    const column = open === undefined ? undefined : readIdentifier(definition, open);
    if (column === undefined) return undefined;
    return definition.slice(column.end) === " <> ''::text))"
      ? { rule: 'notEmpty', column: column.value }
      : undefined;
  };

  // The two types in either order: PostgreSQL keeps the order they were written in.
  const jsonTop = (): CheckRule | undefined => {
    const open = skip(definition, 0, 'CHECK ((jsonb_typeof(', 'CHECK ((pg_catalog.jsonb_typeof(');
    const column = open === undefined ? undefined : readIdentifier(definition, open);
    if (column === undefined) return undefined;
    const rest = definition.slice(column.end);
    return rest === ") = ANY (ARRAY['array'::text, 'object'::text])))" ||
      rest === ") = ANY (ARRAY['object'::text, 'array'::text])))"
      ? { rule: 'jsonTop', column: column.value }
      : undefined;
  };

  // A whole number as PostgreSQL writes it back: 5, '-5'::integer, and for
  // a bigint column a number past 32 bits as '9007199254740991'::bigint.
  const wholeNumber = (at: number): { value: number; end: number } | undefined => {
    const found =
      /^(?:(0|[1-9][0-9]{0,15})(?![0-9])|'(-[1-9][0-9]{0,9})'::integer|'(-?[1-9][0-9]{0,15})'::bigint)/.exec(
        definition.slice(at),
      );
    const digits = found?.[1] ?? found?.[2] ?? found?.[3];
    if (found === null || digits === undefined) return undefined;
    const value = Number(digits);
    // PostgreSQL writes a number as a bigint only when it does not fit 32 bits.
    if (found[3] !== undefined && Math.abs(value) <= 2_147_483_648) return undefined;
    return Number.isSafeInteger(value) ? { value, end: at + found[0].length } : undefined;
  };

  /** The limits of one column, either or both, as our SQL writes them: the lower first. */
  interface Limits<Value> {
    readonly column: string;
    readonly min?: Value;
    readonly max?: Value;
  }

  // One limit, "c >= 1", from a position; where it ends, and which limit it is.
  const limit = <Value>(
    at: number,
    read: (at: number) => { value: Value; end: number } | undefined,
  ): (Limits<Value> & { end: number }) | undefined => {
    const column = readIdentifier(definition, at);
    if (column === undefined) return undefined;
    const isMin = definition.startsWith(' >= ', column.end);
    if (!isMin && !definition.startsWith(' <= ', column.end)) return undefined;
    const found = read(column.end + ' >= '.length);
    if (found === undefined) return undefined;
    return {
      column: column.value,
      end: found.end,
      ...(isMin ? { min: found.value } : { max: found.value }),
    };
  };

  // One limit or two of one column, each value read by `read`. Any other
  // text is not read: a difference.
  const limits = <Value>(
    read: (at: number) => { value: Value; end: number } | undefined,
  ): Limits<Value> | undefined => {
    const one = skip(definition, 0, 'CHECK ((');
    const only = one === undefined ? undefined : limit(one, read);
    if (only !== undefined && definition.slice(only.end) === '))') {
      return only.min === undefined
        ? { column: only.column, ...(only.max === undefined ? {} : { max: only.max }) }
        : { column: only.column, min: only.min };
    }
    const two = skip(definition, 0, 'CHECK (((');
    const first = two === undefined ? undefined : limit(two, read);
    const and = first === undefined ? undefined : skip(definition, first.end, ') AND (');
    const second = and === undefined ? undefined : limit(and, read);
    if (first === undefined || second === undefined) return undefined;
    if (definition.slice(second.end) !== ')))') return undefined;
    // Our SQL writes the lower limit first, on one column.
    if (first.min === undefined || second.max === undefined || first.column !== second.column) {
      return undefined;
    }
    return { column: first.column, min: first.min, max: second.max };
  };

  const range = (): CheckRule | undefined => {
    const found = limits(wholeNumber);
    return found === undefined ? undefined : { rule: 'range', ...found };
  };

  // An instant as a session in UTC with the ISO date style writes it back
  // (ADR 0160): '2026-12-14 21:30:00+00', the fraction without the zeros at
  // its end, and the type by its long name. Any other form, of a session
  // that is not ours or of a hand, is no instant here: a difference.
  const instant = (at: number): { value: string; end: number } | undefined => {
    const found =
      /^'(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?\+00'::timestamp with time zone/.exec(
        definition.slice(at),
      );
    if (found === null) return undefined;
    const value = `${found[1] ?? ''}T${found[2] ?? ''}.${(found[3] ?? '').padEnd(3, '0')}Z`;
    return isInstant(value) ? { value, end: at + found[0].length } : undefined;
  };

  const instantRange = (): CheckRule | undefined => {
    const found = limits(instant);
    return found === undefined ? undefined : { rule: 'instantRange', ...found };
  };

  // A decimal as PostgreSQL writes a numeric constant back (ADR 0165),
  // measured on PostgreSQL 18: bare when it has a point and no sign (0.50),
  // quoted with its type otherwise ('-1.50'::numeric, '100'::numeric), and
  // a whole number that was written without quotes in brackets
  // ((100)::numeric). The value is kept in its shortest form: the limits
  // are compared by value, and the digits after the point that a constraint
  // was written with are no part of it. Any other form is no decimal here.
  const decimal = (at: number): { value: string; end: number } | undefined => {
    const found =
      /^(?:([0-9]{1,39}\.[0-9]{1,38})(?![0-9.])|'(-?[0-9]{1,39}(?:\.[0-9]{1,38})?)'::numeric|\((-?[0-9]{1,38})\)::numeric)/.exec(
        definition.slice(at),
      );
    const text = found?.[1] ?? found?.[2] ?? found?.[3];
    if (found === null || text === undefined || !isDecimal(text)) return undefined;
    return { value: shortestDecimal(text), end: at + found[0].length };
  };

  const decimalRange = (): CheckRule | undefined => {
    const found = limits(decimal);
    return found === undefined ? undefined : { rule: 'decimalRange', ...found };
  };

  // One pair, "(a IS NULL) = (b IS NULL)", from a position.
  const pair = (at: number): { first: string; other: string; end: number } | undefined => {
    const open = skip(definition, at, '(');
    const first = open === undefined ? undefined : readIdentifier(definition, open);
    const equals = first === undefined ? undefined : skip(definition, first.end, ' IS NULL) = (');
    const other = equals === undefined ? undefined : readIdentifier(definition, equals);
    const end = other === undefined ? undefined : skip(definition, other.end, ' IS NULL)');
    if (first === undefined || other === undefined || end === undefined) return undefined;
    return { first: first.value, other: other.value, end };
  };

  const together = (): CheckRule | undefined => {
    const one = skip(definition, 0, 'CHECK ((');
    const only = one === undefined ? undefined : pair(one);
    if (only !== undefined && definition.slice(only.end) === '))') {
      return only.first === only.other
        ? undefined
        : { rule: 'together', columns: [only.first, only.other] };
    }
    // Several pairs, each of the first column with another one.
    let at = skip(definition, 0, 'CHECK (((');
    const columns: string[] = [];
    while (at !== undefined) {
      const next = pair(at);
      if (next === undefined) return undefined;
      if (columns.length === 0) columns.push(next.first);
      if (next.first !== columns[0] || columns.includes(next.other)) return undefined;
      columns.push(next.other);
      if (definition.slice(next.end) === ')))') {
        return columns.length > 2 ? { rule: 'together', columns } : undefined;
      }
      at = skip(definition, next.end, ') AND (');
    }
    return undefined;
  };

  return (
    maxLength() ??
    slugFormat() ??
    notEmpty() ??
    jsonTop() ??
    listOf() ??
    listShape() ??
    oneOf() ??
    range() ??
    instantRange() ??
    decimalRange() ??
    together()
  );
}

const list = (names: readonly string[]): string => names.join(', ');
const sameList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/** A constraint of a model in words, for the message. Never SQL to run. */
function describeConstraint(table: StorageTable, constraint: StorageConstraint): string {
  switch (constraint.kind) {
    case 'primaryKey':
      return 'a primary key on (' + list(constraint.columns) + ')';
    case 'unique':
      return 'unique on (' + list(constraint.columns) + ')';
    case 'foreignKey':
      return (
        'a foreign key on (' +
        list(constraint.columns) +
        ') to ' +
        table.schema +
        '.' +
        constraint.referencedTable +
        ' (' +
        list(constraint.referencedColumns) +
        '), deleting with it'
      );
    case 'check': {
      const check = constraint.check;
      if (check.rule === 'maxLength') {
        return 'a check that ' + check.column + ' has at most ' + String(check.max) + ' characters';
      }
      if (check.rule === 'slugFormat') return 'a check that ' + check.column + ' is a slug';
      if (check.rule === 'notEmpty') {
        return 'a check that ' + check.column + ' is not the empty string';
      }
      if (check.rule === 'jsonTop') {
        return 'a check that ' + check.column + ' is a JSON object or a JSON list';
      }
      if (check.rule === 'listShape') {
        return (
          'a check that ' +
          check.column +
          ' is a list of one dimension, counted from 1, with at least one element'
        );
      }
      if (check.rule === 'listOf') {
        return (
          'a check that ' + check.column + ' is a list made only of ' + JSON.stringify(check.values)
        );
      }
      if (check.rule === 'together') {
        return 'a check that ' + list(check.columns) + ' are all empty or all set';
      }
      if (check.rule === 'range') {
        return (
          'a check that ' +
          check.column +
          ' is' +
          (check.min === undefined ? '' : ' at least ' + String(check.min)) +
          (check.min !== undefined && check.max !== undefined ? ' and' : '') +
          (check.max === undefined ? '' : ' at most ' + String(check.max))
        );
      }
      if (check.rule === 'instantRange') {
        return (
          'a check that ' +
          check.column +
          ' is' +
          (check.min === undefined ? '' : ' not before ' + check.min) +
          (check.min !== undefined && check.max !== undefined ? ' and' : '') +
          (check.max === undefined ? '' : ' not after ' + check.max)
        );
      }
      if (check.rule === 'decimalRange') {
        return (
          'a check that ' +
          check.column +
          ' is' +
          (check.min === undefined ? '' : ' at least ' + check.min) +
          (check.min !== undefined && check.max !== undefined ? ' and' : '') +
          (check.max === undefined ? '' : ' at most ' + check.max)
        );
      }
      return 'a check that ' + check.column + ' is one of ' + JSON.stringify(check.values);
    }
  }
}

function sameRule(found: CheckRule | undefined, expected: CheckRule): boolean {
  if (found?.rule !== expected.rule) return false;
  if (expected.rule === 'together') {
    // "All empty or none" is a property of the set: no order of the columns means anything.
    return (
      found.rule === 'together' &&
      sameList([...found.columns].sort(compareText), [...expected.columns].sort(compareText))
    );
  }
  if (found.rule === 'together' || found.column !== expected.column) return false;
  if (expected.rule === 'maxLength')
    return found.rule === 'maxLength' && found.max === expected.max;
  if (expected.rule === 'range') {
    return found.rule === 'range' && found.min === expected.min && found.max === expected.max;
  }
  if (expected.rule === 'instantRange') {
    return (
      found.rule === 'instantRange' && found.min === expected.min && found.max === expected.max
    );
  }
  if (expected.rule === 'decimalRange') {
    // By value, exactly: 0.5 and 0.50 are one limit, 0.50 and 0.51 are two (ADR 0165).
    const sameLimit = (left: string | undefined, right: string | undefined): boolean =>
      left === undefined || right === undefined
        ? left === right
        : isDecimal(left) && isDecimal(right) && compareDecimals(left, right) === 0;
    return (
      found.rule === 'decimalRange' &&
      sameLimit(found.min, expected.min) &&
      sameLimit(found.max, expected.max)
    );
  }
  if (expected.rule === 'listOf') {
    // Contained-in is a question of a set: no order of the values means anything.
    return (
      found.rule === 'listOf' &&
      sameList([...found.values].sort(compareText), [...expected.values].sort(compareText))
    );
  }
  if (expected.rule === 'oneOf') {
    // IN is a set: PostgreSQL keeps the order it was written in, and no order means anything.
    return (
      found.rule === 'oneOf' &&
      sameList([...found.values].sort(compareText), [...expected.values].sort(compareText))
    );
  }
  return true;
}

function sameConstraint(
  table: StorageTable,
  expected: StorageConstraint,
  found: CatalogConstraint,
): boolean {
  if (!found.isPlain) return false;
  switch (expected.kind) {
    case 'primaryKey':
      return found.kind === 'p' && sameList(found.columns, expected.columns);
    case 'unique':
      // UNIQUE NULLS NOT DISTINCT is another constraint, and only its definition says so.
      return (
        found.kind === 'u' &&
        sameList(found.columns, expected.columns) &&
        !found.definition.includes('NULLS NOT DISTINCT')
      );
    case 'foreignKey':
      return (
        found.kind === 'f' &&
        sameList(found.columns, expected.columns) &&
        found.references !== null &&
        found.references.schema === table.schema &&
        found.references.table === expected.referencedTable &&
        sameList(found.references.columns, expected.referencedColumns) &&
        found.references.onDelete === 'c' &&
        found.references.onUpdate === 'a' &&
        found.references.match === 's'
      );
    case 'check':
      return (
        found.kind === 'c' &&
        // The columns the catalog says the constraint is on, whatever its expression says.
        sameList(
          [...found.columns].sort(compareText),
          [...checkColumns(expected.check)].sort(compareText),
        ) &&
        sameRule(readCheckDefinition(found.definition), expected.check)
      );
  }
}

function sameIndex(expected: StorageIndex, found: CatalogIndex): boolean {
  return (
    found.isPlain &&
    // A B-tree where the model has a GIN index serves no filter of a list,
    // and the other way round no sort: the method is part of what an index is.
    found.method === (expected.method ?? 'btree') &&
    found.isUnique === expected.isUnique &&
    found.order === expected.order &&
    sameList(found.columns, expected.columns)
  );
}

/** What a view reads, as its definition says it. */
export interface ViewDefinition {
  /** The names of the columns, in order. */
  readonly columns: readonly string[];
}

/**
 * What a view reads, from the text `pg_get_viewdef` gives back, or
 * undefined when the text is not exactly the one form our SQL comes back
 * as (plan repository, ADR 0189):
 *
 *      SELECT id,
 *         total,
 *         "Order"
 *        FROM content.orders;
 *
 * `SELECT`, names of columns separated by commas, `FROM`, one table, and
 * the end. **Anything else is not read, and what is not read is a
 * difference:** `AS`, an alias of the table, a column written with its
 * table, an expression, a cast, `DISTINCT`, `WHERE`, a join, a second
 * table. PostgreSQL writes a keyword in upper case and quotes a name that
 * is one, so a bare word in lower case is a name.
 *
 * **The table is read for its form only, and its name is not returned.**
 * PostgreSQL writes it with its schema or without, by the search path of
 * the session that asks, so the text cannot say which table it is. That
 * is asked of the catalog by number (`reads` of the relation).
 */
export function readViewDefinition(definition: string): ViewDefinition | undefined {
  const gap = (at: number): number => {
    let end = at;
    while (end < definition.length && /\s/.test(definition[end] ?? '')) end += 1;
    return end;
  };
  /** A keyword with white space after it. */
  const word = (at: number, keyword: string): number | undefined => {
    const end = skip(definition, at, keyword);
    return end === undefined || gap(end) === end ? undefined : gap(end);
  };

  let at = word(gap(0), 'SELECT');
  if (at === undefined) return undefined;
  const columns: string[] = [];
  for (;;) {
    const column = readIdentifier(definition, at);
    if (column === undefined) return undefined;
    columns.push(column.value);
    const comma = skip(definition, column.end, ',');
    if (comma === undefined) {
      at = column.end;
      break;
    }
    at = gap(comma);
  }
  // White space, then FROM: a name followed by anything else is no plain column.
  if (gap(at) === at) return undefined;
  at = word(gap(at), 'FROM');
  if (at === undefined) return undefined;
  // One table, with its schema or without it.
  const first = readIdentifier(definition, at);
  if (first === undefined) return undefined;
  const dot = skip(definition, first.end, '.');
  const table = dot === undefined ? first : readIdentifier(definition, dot);
  if (table === undefined) return undefined;
  const end = skip(definition, table.end, ';');
  if (end === undefined || gap(end) !== definition.length) return undefined;
  return { columns };
}

/** The one rule a view has: the one that makes it a view. */
const isReturnRule = (rule: CatalogRelation['rules'][number]): boolean =>
  rule.name === '_RETURN' && rule.event === '1' && rule.isInstead;

/**
 * A view of the model against the relation of its name, which is a view
 * (plan repository, ADR 0189). A view reads `content` as its owner, so
 * what the delivery role can read through it is decided by its text alone:
 * everything that could change what the view does is held here.
 */
function compareView(
  view: StorageView,
  model: StorageModel,
  relation: CatalogRelation,
): string[] {
  const where = view.schema + '.' + view.name;
  const name = 'the view ' + where;
  // The owner, triggers.
  const differences: string[] = compareNothingExpected(where, relation);

  if (relation.options.length > 0) {
    differences.push(
      name + ' has the options ' + list(relation.options) + ', and a view of a snapshot has none',
    );
  }

  const expected = view.columns.map((column) => column.name);
  const read = readViewDefinition(relation.viewDefinition ?? '');
  if (read === undefined) {
    differences.push(
      name +
        ' is not a list of columns of one table, the only form a view of a snapshot has: ' +
        (relation.viewDefinition ?? '').replace(/\s+/g, ' ').trim(),
    );
  } else if (!sameList(read.columns, expected)) {
      differences.push(
        name +
          ' reads the columns ' +
          list(read.columns) +
          ', and the snapshot says ' +
          list(expected),
    );
  }
  // Which table it reads is asked of the catalog, never of the text: the
  // text names it by the search path of the session.
  const reads = 'content.' + view.table;
  if (relation.reads.length !== 1 || relation.reads[0] !== reads) {
    differences.push(
      name +
        ' reads ' +
        (relation.reads.length === 0 ? 'no table' : list(relation.reads)) +
        ', and the snapshot says ' +
        reads,
    );
  }

  // The columns of the view itself: each is the column of the table.
  const found = relation.columns.map((column) => column.name);
  if (!sameList(found, expected)) {
    differences.push(
      name + ' returns the columns ' + list(found) + ', and the snapshot says ' + list(expected),
    );
  }
  const table = model.tables.find(
    (candidate) => candidate.schema === 'content' && candidate.key === view.key,
  );
  for (const column of view.columns) {
    const own = table?.columns.find((candidate) => candidate.key === column.key);
    const returned = relation.columns.find((candidate) => candidate.name === column.name);
    if (own === undefined) {
      differences.push(
        name + ' has the column ' + column.name + ', which the table of the snapshot does not have',
      );
      continue;
    }
    if (returned === undefined) continue;
    if (returned.type !== typeAsPrinted(own.type) || returned.collation !== own.collation) {
      differences.push(
        'the column ' +
          where +
          '.' +
          column.name +
          ' is ' +
          returned.type +
          (returned.collation === null ? '' : ' with the collation ' + returned.collation) +
          ', and the column of the table is ' +
          typeAsPrinted(own.type) +
          (own.collation === null ? '' : ' with the collation ' + own.collation),
      );
    }
  }

  if (!relation.rules.some(isReturnRule)) {
    differences.push(name + ' lacks the rule that makes a relation a view');
  }
  for (const rule of relation.rules) {
    if (isReturnRule(rule)) continue;
    differences.push(
      'the rule ' + rule.name + ' on ' + where + ' is in the database, and a snapshot has no rules',
    );
  }

  // Every grant, whoever it is for: exactly those of the snapshot.
  for (const grant of relation.grants) {
    const on = grant.column === null ? where : where + '.' + grant.column;
    const granted =
      grant.column === null &&
      grant.privilege === 'SELECT' &&
      view.grants.some((one) => one.role === grant.grantee);
    if (grant.grantee === 'public') {
      differences.push('PUBLIC has ' + grant.privilege + ' on ' + on + ', and PUBLIC has nothing');
    } else if (!granted) {
      differences.push(
        'the role ' +
          grant.role +
          ' has ' +
          grant.privilege +
          ' on ' +
          on +
          ', which the snapshot does not grant',
      );
    } else if (grant.isGrantable) {
      differences.push(
        'the role ' +
          grant.role +
          ' may grant ' +
          grant.privilege +
          ' on ' +
          on +
          ' to others (WITH GRANT OPTION)',
      );
    }
  }
  for (const one of view.grants) {
    const held = relation.grants.some(
      (grant) =>
        grant.grantee === one.role && grant.column === null && grant.privilege === 'SELECT',
    );
    if (!held) {
      differences.push(
        'the ' + one.role + ' role lacks SELECT on ' + where + ', which the snapshot grants',
      );
    }
  }
  return differences;
}

/** What is in one list by name and not in the other, and the pairs that are in both. */
function matchByName<Expected extends { name: string }, Found extends { name: string }>(
  expected: readonly Expected[],
  found: readonly Found[],
): { missing: Expected[]; extra: Found[]; both: [Expected, Found][] } {
  const byName = new Map(found.map((item) => [item.name, item]));
  const both: [Expected, Found][] = [];
  const missing: Expected[] = [];
  for (const item of expected) {
    const other = byName.get(item.name);
    if (other === undefined) missing.push(item);
    else both.push([item, other]);
  }
  const names = new Set(expected.map((item) => item.name));
  return { missing, extra: found.filter((item) => !names.has(item.name)), both };
}

/** What a model never has, on a table that it has. */
function compareNothingExpected(where: string, relation: CatalogRelation): string[] {
  const differences: string[] = [];
  if (!relation.isOwnedByOwnerRole) {
    differences.push(
      where +
        ' belongs to the role ' +
        relation.owner +
        ', not to the owner role of the installation',
    );
  }
  for (const trigger of relation.triggers) {
    differences.push(
      'the trigger ' +
        trigger +
        ' on ' +
        where +
        ' is in the database, and a snapshot has no triggers',
    );
  }
  if (relation.hasRowSecurity) {
    differences.push(where + ' has row security switched on or forced, and a snapshot has none');
  }
  for (const policy of relation.policies) {
    differences.push(
      'the policy ' +
        policy +
        ' on ' +
        where +
        ' is in the database, and a snapshot has no policies',
    );
  }
  return differences;
}

function compareGrants(table: StorageTable, relation: CatalogRelation): string[] {
  const where = table.schema + '.' + table.name;
  const differences: string[] = [];
  const names = new Map<string, string>();

  for (const grant of relation.grants) {
    names.set(grant.grantee, grant.role);
    const on = grant.column === null ? where : 'the column ' + where + '.' + grant.column;
    const granted =
      grant.column === null &&
      table.grants.some(
        (expected) =>
          expected.role === grant.grantee &&
          expected.privileges.some((privilege) => privilege.toUpperCase() === grant.privilege),
      );
    if (grant.grantee === 'public') {
      differences.push('PUBLIC has ' + grant.privilege + ' on ' + on + ', and PUBLIC has nothing');
    } else if (!granted) {
      differences.push(
        'the role ' +
          grant.role +
          ' has ' +
          grant.privilege +
          ' on ' +
          on +
          ', which the snapshot does not grant',
      );
    } else if (grant.isGrantable) {
      differences.push(
        'the role ' +
          grant.role +
          ' may grant ' +
          grant.privilege +
          ' on ' +
          on +
          ' to others (WITH GRANT OPTION)',
      );
    }
  }
  for (const expected of table.grants) {
    for (const privilege of expected.privileges) {
      const held = relation.grants.some(
        (grant) =>
          grant.grantee === expected.role &&
          grant.column === null &&
          grant.privilege === privilege.toUpperCase(),
      );
      if (!held) {
        differences.push(
          'the ' +
            expected.role +
            ' role' +
            (names.has(expected.role) ? ' ' + (names.get(expected.role) ?? '') : '') +
            ' lacks ' +
            privilege.toUpperCase() +
            ' on ' +
            where +
            ', which the snapshot grants',
        );
      }
    }
  }
  return differences;
}

function compareTable(table: StorageTable, relation: CatalogRelation): string[] {
  const where = table.schema + '.' + table.name;
  const differences: string[] = compareNothingExpected(where, relation);
  // A rule on a table runs as the owner of the table, as a trigger does.
  for (const rule of relation.rules) {
    differences.push(
      'the rule ' + rule.name + ' on ' + where + ' is in the database, and a snapshot has no rules',
    );
  }

  const columns = matchByName(table.columns, relation.columns);
  for (const column of columns.missing) {
    differences.push('the column ' + where + '.' + column.name + ' is missing');
  }
  for (const column of columns.extra) {
    differences.push(
      'the column ' +
        where +
        '.' +
        column.name +
        ' (' +
        column.type +
        ') is in the database and not in the snapshot',
    );
  }
  for (const [expected, found] of columns.both) {
    const name = 'the column ' + where + '.' + expected.name;
    if (found.type !== typeAsPrinted(expected.type)) {
      differences.push(
        name +
          ' has the type ' +
          found.type +
          ', and the snapshot says ' +
          typeAsPrinted(expected.type),
      );
    }
    if (found.collation !== expected.collation) {
      differences.push(
        name +
          ' has ' +
          (found.collation === null
            ? 'the collation of the database'
            : 'the collation ' + found.collation) +
          ', and the snapshot says ' +
          (expected.collation ?? 'that of the database'),
      );
    }
    if (found.isNullable !== expected.isNullable) {
      differences.push(
        name +
          (found.isNullable ? ' allows NULL' : ' is NOT NULL') +
          ', and the snapshot says ' +
          (expected.isNullable ? 'that it allows NULL' : 'NOT NULL'),
      );
    }
    const defaults: readonly (string | null)[] =
      expected.default === null ? [null] : DEFAULTS[expected.default];
    if (found.isComputed) {
      differences.push(
        name + ' is an identity or a generated column, which the snapshot has none of',
      );
    } else if (!defaults.includes(found.default)) {
      differences.push(
        name +
          ' has ' +
          (found.default === null ? 'no default' : 'the default ' + found.default) +
          ', and the snapshot says ' +
          (defaults[0] ?? 'no default'),
      );
    }
  }

  const constraints = matchByName(table.constraints, relation.constraints);
  for (const constraint of constraints.missing) {
    differences.push(
      'the constraint ' +
        constraint.name +
        ' on ' +
        where +
        ' is missing (' +
        describeConstraint(table, constraint) +
        ')',
    );
  }
  for (const constraint of constraints.extra) {
    differences.push(
      'the constraint ' +
        constraint.name +
        ' on ' +
        where +
        ' is in the database and not in the snapshot: ' +
        constraint.definition,
    );
  }
  for (const [expected, found] of constraints.both) {
    if (!sameConstraint(table, expected, found)) {
      differences.push(
        'the constraint ' +
          expected.name +
          ' on ' +
          where +
          ' is ' +
          found.definition +
          (found.isPlain ? '' : ' (deferrable, not validated or not enforced)') +
          ', and the snapshot says ' +
          describeConstraint(table, expected),
      );
    }
  }

  const indexes = matchByName(table.indexes, relation.indexes);
  const describeIndex = (index: StorageIndex): string =>
    (index.isUnique ? 'a unique index' : index.method === 'gin' ? 'a GIN index' : 'an index') +
    ' on (' +
    list(index.columns) +
    ')' +
    (index.order === 'ascending' ? '' : ', each descending with empty values last');
  for (const index of indexes.missing) {
    differences.push(
      'the index ' + index.name + ' on ' + where + ' is missing (' + describeIndex(index) + ')',
    );
  }
  for (const index of indexes.extra) {
    differences.push(
      'the index ' +
        index.name +
        ' on ' +
        where +
        ' is in the database and not in the snapshot: ' +
        index.definition,
    );
  }
  for (const [expected, found] of indexes.both) {
    if (!sameIndex(expected, found)) {
      differences.push(
        'the index ' +
          expected.name +
          ' on ' +
          where +
          ' is ' +
          found.definition +
          ', and the snapshot says ' +
          describeIndex(expected) +
          ', plain',
      );
    }
  }
  differences.push(...compareGrants(table, relation));
  return differences;
}

/**
 * Everything in which a database differs from a storage model: what is
 * missing, what is different and what is there and should not be. An empty
 * list means that the tables, columns, types, nullability, defaults,
 * constraints, indexes and grants of `content` and `published` are exactly
 * those of the model, that every table belongs to the owner role, and that
 * none has a trigger, a policy or row security.
 *
 * Each difference is a sentence for the operator, in a fixed order. The
 * definitions in them are PostgreSQL's own text, to be read, not run.
 *
 * @param model     the snapshot the database should be at
 * @param relations what \`readCatalog\` found
 */
export function compareCatalog(
  model: StorageModel,
  relations: readonly CatalogRelation[],
): string[] {
  const differences: string[] = [];
  const found = new Map(
    relations.map((relation) => [relation.schema + '.' + relation.name, relation]),
  );
  const views = model.views ?? [];
  const expected = new Set(
    [...model.tables, ...views].map((entry) => entry.schema + '.' + entry.name),
  );

  for (const table of model.tables) {
    const where = table.schema + '.' + table.name;
    const relation = found.get(where);
    if (relation === undefined) {
      differences.push('the table ' + where + ' is missing');
    } else if (!relation.isPlain) {
      differences.push(
        where +
          ' is ' +
          (relation.kind === 'r'
            ? 'a table that is not permanent, or a partition, or inherits'
            : (RELATION_KINDS[relation.kind] ?? 'a relation of kind ' + relation.kind)) +
          ', and the snapshot says a plain table',
      );
    } else {
      differences.push(...compareTable(table, relation));
    }
  }
  for (const view of views) {
    const where = view.schema + '.' + view.name;
    const relation = found.get(where);
    if (relation === undefined) {
      differences.push('the view ' + where + ' is missing');
    } else if (relation.kind !== 'v') {
      // A table or a materialized view of the name, which could hold a copy of anything.
      differences.push(
        where +
          ' is ' +
          (RELATION_KINDS[relation.kind] ?? 'a relation of kind ' + relation.kind) +
          ', and the snapshot says a view',
      );
    } else {
      differences.push(...compareView(view, model, relation));
    }
  }
  for (const relation of relations) {
    const where = relation.schema + '.' + relation.name;
    if (!expected.has(where)) {
      differences.push(
        where +
          ' (' +
          (RELATION_KINDS[relation.kind] ?? 'a relation of kind ' + relation.kind) +
          ') is in the database and not in the snapshot',
      );
    }
  }
  return differences;
}
