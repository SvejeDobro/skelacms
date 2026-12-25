import type {
  FieldDefinition,
  FieldDefinitionByType,
  FieldType,
} from '../../schema/field-definition.ts';
import type { ColumnCarry, ColumnType } from '../migrations/storage-column.ts';
import type { ListType, PartType } from '../reads/readable-field.ts';
import type { AnyReadPart } from '../reads/read-part.ts';

import { booleanData } from './boolean.ts';
import type { DataPart } from './data-part.ts';
import { dateData } from './date.ts';
import { datetimeData } from './datetime.ts';
import { decimalData } from './decimal.ts';
import { enumData, optionListRead } from './enum.ts';
import { integerData } from './integer.ts';
import { jsonData } from './json.ts';
import { amountRead, currencyRead, moneyData } from './money.ts';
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
  money: moneyData,
  json: jsonData,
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

/**
 * How a migration carries every value of a column of the first type into
 * one of the second, where the part of some field type says that none is
 * lost and no row can refuse it (plan repository, ADR 0183), or undefined.
 * The migration engine asks this and names no type.
 */
export function carriedColumnTypeChange(from: ColumnType, to: ColumnType): ColumnCarry | undefined {
  for (const part of Object.values(DATA_PARTS)) {
    const carry = part.carriesOver(from, to);
    if (carry !== undefined) return carry;
  }
  return undefined;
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
  money: moneyData.read,
  json: jsonData.read,
} satisfies Readonly<Record<FieldType, AnyReadPart>>;

/** How a query reads each part of a value of several columns (ADR 0168). */
export const PART_READ_PARTS = {
  amountPart: amountRead,
  currencyPart: currencyRead,
} satisfies Readonly<Record<PartType, AnyReadPart>>;

/** How a query reads each type of list a field may hold (ADR 0182). */
export const LIST_READ_PARTS = {
  optionList: optionListRead,
} satisfies Readonly<Record<ListType, AnyReadPart>>;

/**
 * The members of a value of a type that is held in several columns, each
 * with the type a query reads it by, or undefined for a type whose value
 * is in one column (ADR 0171). For a layer that builds something for each
 * type and has no field at hand: a GraphQL schema.
 */
export function valueMembersOf(
  type: FieldType,
): readonly { readonly name: string; readonly type: PartType }[] | undefined {
  return DATA_PARTS[type].members?.list;
}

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
    case 'money':
      return use(DATA_PARTS.money, field);
    case 'json':
      return use(DATA_PARTS.json, field);
  }
}
