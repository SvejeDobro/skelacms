import { Ajv } from 'ajv';
import Type from 'typebox';

// The shape of a migration's snapshot on disk (plan repository, ADR 0050):
// a storage model as JSON. Only this check lives in the validation layer,
// because TypeBox and Ajv are confined to it; everything else about
// snapshots is in the data layer.
//
// It is deliberately written out here and not derived from the types of the
// storage model: a snapshot is a file that anyone can edit, and what is read
// from it is checked against a list, value by value.

const strict = { additionalProperties: false } as const;
const names = Type.Array(Type.String());

/** A decimal as it is written; the same pattern as in the data layer, which this layer does not import. */
const DECIMAL = '^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$';

const Column = Type.Object(
  {
    key: Type.String(),
    name: Type.String(),
    type: Type.Union([
      Type.Literal('uuid'),
      Type.Literal('text'),
      Type.Literal('date'),
      Type.Literal('integer'),
      Type.Literal('bigint'),
      Type.Literal('boolean'),
      Type.Literal('timestamptz(3)'),
      Type.Literal('jsonb'),
      Type.Literal('text[]'),
      // `numeric(precision,scale)` (ADR 0150). The limits of the two numbers, the data layer checks.
      Type.Unsafe<`numeric(${number},${number})`>(
        Type.String({ pattern: '^numeric\\([1-9][0-9]?,(0|[1-9][0-9]?)\\)$' }),
      ),
    ]),
    isNullable: Type.Boolean(),
    default: Type.Union([Type.Literal('uuidv7'), Type.Null()]),
    collation: Type.Union([Type.Literal('C'), Type.Null()]),
  },
  strict,
);

const Check = Type.Union([
  Type.Object(
    {
      rule: Type.Literal('maxLength'),
      column: Type.String(),
      max: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    },
    strict,
  ),
  Type.Object({ rule: Type.Literal('slugFormat'), column: Type.String() }, strict),
  Type.Object({ rule: Type.Literal('notEmpty'), column: Type.String() }, strict),
  Type.Object({ rule: Type.Literal('jsonTop'), column: Type.String() }, strict),
  Type.Object({ rule: Type.Literal('oneOf'), column: Type.String(), values: names }, strict),
  Type.Object({ rule: Type.Literal('listOf'), column: Type.String(), values: names }, strict),
  Type.Object({ rule: Type.Literal('listShape'), column: Type.String() }, strict),
  Type.Object(
    {
      rule: Type.Literal('range'),
      column: Type.String(),
      min: Type.Optional(Type.Integer()),
      max: Type.Optional(Type.Integer()),
    },
    strict,
  ),
  // The limits of an instant (ADR 0152). That each is an instant, the reader of a migration checks.
  Type.Object(
    {
      rule: Type.Literal('instantRange'),
      column: Type.String(),
      min: Type.Optional(Type.String({ minLength: 24, maxLength: 24 })),
      max: Type.Optional(Type.String({ minLength: 24, maxLength: 24 })),
    },
    strict,
  ),
  // The limits of a decimal (ADR 0165), as text: a number of 38 digits is no JSON number.
  Type.Object(
    {
      rule: Type.Literal('decimalRange'),
      column: Type.String(),
      min: Type.Optional(Type.String({ maxLength: 41, pattern: DECIMAL })),
      max: Type.Optional(Type.String({ maxLength: 41, pattern: DECIMAL })),
    },
    strict,
  ),
  // The columns of one field that are empty together or set together (ADR 0156).
  Type.Object(
    { rule: Type.Literal('together'), columns: Type.Array(Type.String(), { minItems: 2 }) },
    strict,
  ),
]);

const Constraint = Type.Union([
  Type.Object({ kind: Type.Literal('primaryKey'), name: Type.String(), columns: names }, strict),
  Type.Object({ kind: Type.Literal('unique'), name: Type.String(), columns: names }, strict),
  Type.Object(
    {
      kind: Type.Literal('foreignKey'),
      name: Type.String(),
      columns: names,
      referencedTable: Type.String(),
      referencedColumns: names,
      onDelete: Type.Literal('cascade'),
    },
    strict,
  ),
  Type.Object({ kind: Type.Literal('check'), name: Type.String(), check: Check }, strict),
]);

const Table = Type.Object(
  {
    key: Type.String(),
    schema: Type.Union([Type.Literal('content'), Type.Literal('published')]),
    name: Type.String(),
    columns: Type.Array(Column),
    constraints: Type.Array(Constraint),
    indexes: Type.Array(
      Type.Object(
        {
          name: Type.String(),
          isUnique: Type.Boolean(),
          columns: names,
          order: Type.Union([Type.Literal('ascending'), Type.Literal('descendingNullsLast')]),
          // Left out for a B-tree, so that a snapshot without a list is what it was (ADR 0182).
          method: Type.Optional(Type.Literal('gin')),
        },
        strict,
      ),
    ),
    grants: Type.Array(
      Type.Object(
        {
          role: Type.Union([Type.Literal('admin'), Type.Literal('delivery')]),
          privileges: Type.Array(
            Type.Union([
              Type.Literal('select'),
              Type.Literal('insert'),
              Type.Literal('update'),
              Type.Literal('delete'),
            ]),
          ),
        },
        strict,
      ),
    ),
  },
  strict,
);

// A view of `published` (ADR 0187, 0188). What is granted on one is one
// value, written out: a view reads `content` as its owner, so a snapshot
// that grants more, or to another role, is not a storage model.
const View = Type.Object(
  {
    key: Type.String(),
    schema: Type.Literal('published'),
    name: Type.String(),
    table: Type.String(),
    columns: Type.Array(Type.Object({ key: Type.String(), name: Type.String() }, strict), {
      minItems: 1,
    }),
    grants: Type.Tuple([
      Type.Object(
        { role: Type.Literal('delivery'), privileges: Type.Tuple([Type.Literal('select')]) },
        strict,
      ),
    ]),
  },
  strict,
);

const SnapshotSchema = Type.Object(
  {
    modelVersion: Type.Literal(1),
    tables: Type.Array(Table),
    // Left out of a snapshot without a view, so that it is what it was (ADR 0188).
    views: Type.Optional(Type.Array(View)),
  },
  strict,
);

const ajv = new Ajv({ allErrors: false, strict: true });
const hasSnapshotShape = ajv.compile(SnapshotSchema);

export type SnapshotShape =
  | { readonly isValid: true; readonly snapshot: Type.Static<typeof SnapshotSchema> }
  /** `at` is a JSON pointer to the first place that is wrong; empty for the file as a whole. */
  | { readonly isValid: false; readonly at: string };

/** Checks that a parsed JSON value has the shape of a storage model. */
export function checkSnapshotShape(value: unknown): SnapshotShape {
  if (hasSnapshotShape(value)) return { isValid: true, snapshot: value };
  return { isValid: false, at: hasSnapshotShape.errors?.[0]?.instancePath ?? '' };
}
