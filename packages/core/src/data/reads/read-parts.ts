import { FIELD_READ_PARTS, LIST_READ_PARTS, PART_READ_PARTS } from '../field-types/data-parts.ts';
import type { FilterOperator } from './filter-operator.ts';
import type { ReadableField, ReadableType } from './readable-field.ts';
import type { AnyReadPart } from './read-part.ts';
import { idRead, timeRead } from './system-read-parts.ts';

/**
 * How a query reads every type of value it may name: the field types, from
 * their parts (plan repository, ADR 0146), and the two types of a system
 * column. A type that is missing here does not compile.
 */
export const READ_PARTS = {
  ...FIELD_READ_PARTS,
  ...PART_READ_PARTS,
  ...LIST_READ_PARTS,
  id: idRead,
  time: timeRead,
} satisfies Readonly<Record<ReadableType, AnyReadPart>>;

/** How a query reads a field. No pairing is needed: every type is read through one shape. */
export function readPartOf(field: ReadableField): AnyReadPart {
  return READ_PARTS[field.type];
}

/** Which operators a filter has for a type (ADR 0075). */
export function filterOperatorsOf(type: ReadableType): readonly FilterOperator[] {
  return READ_PARTS[type].operators;
}
