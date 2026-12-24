import type {
  FieldDefinition,
  FieldDefinitionByType,
  FieldType,
} from '../../schema/field-definition.ts';
import type { ColumnType } from '../migrations/storage-column.ts';
import type { AnyReadPart } from '../reads/read-part.ts';

import { booleanData } from './boolean.ts';
import type { DataPart } from './data-part.ts';
import { dateData } from './date.ts';
import { datetimeData } from './datetime.ts';
import { decimalData } from './decimal.ts';
import { enumData } from './enum.ts';
import { integerData } from './integer.ts';
import { slugData } from './slug.ts';
import { textData } from './text.ts';

/**
 * What the data layer knows of every field type (plan repository,
 * ADR 0146). A type that is missing here does not compile.
 */
export const DATA_PARTS = {
  text: textData,
  slug: slugData,
  enum: enumData,
  date: dateData,
  datetime: datetimeData,
  integer: integerData,
  decimal: decimalData,
  boolean: booleanData,
} satisfies { readonly [Type in FieldType]: DataPart<Type> };

/**
 * Whether a migration may change a column of the first type into one of
 * the second: whether the part of some field type says that no row can
 * refuse it and no stored value changes (plan repository, ADR 0164). The
 * migration engine asks this and names no type.
 */
export function isSafeColumnTypeChange(from: ColumnType, to: ColumnType): boolean {
  return Object.values(DATA_PARTS).some((part) => part.isSafeTypeChange(from, to));
}

/** How a query reads each field type: the `read` of every part, by type. */
export const FIELD_READ_PARTS = {
  text: textData.read,
  slug: slugData.read,
  enum: enumData.read,
  date: dateData.read,
  datetime: datetimeData.read,
  integer: integerData.read,
  decimal: decimalData.read,
  boolean: booleanData.read,
} satisfies Readonly<Record<FieldType, AnyReadPart>>;

/** What is done with a field and the part of its type. */
export type WithDataPart<Result> = <Type extends FieldType>(
  part: DataPart<Type>,
  field: FieldDefinitionByType[Type],
) => Result;

/**
 * Hands a field and the part of its type to `use`.
 *
 * The one place of the data layer that pairs the two: the compiler checks
 * that every type has a case and that each field meets the part of its own
 * type. Nothing else in the layer asks what type a field is.
 */
export function withDataPart<Result>(field: FieldDefinition, use: WithDataPart<Result>): Result {
  switch (field.type) {
    case 'text':
      return use(DATA_PARTS.text, field);
    case 'slug':
      return use(DATA_PARTS.slug, field);
    case 'enum':
      return use(DATA_PARTS.enum, field);
    case 'date':
      return use(DATA_PARTS.date, field);
    case 'datetime':
      return use(DATA_PARTS.datetime, field);
    case 'integer':
      return use(DATA_PARTS.integer, field);
    case 'decimal':
      return use(DATA_PARTS.decimal, field);
    case 'boolean':
      return use(DATA_PARTS.boolean, field);
  }
}
