import type { TSchema } from 'typebox';

import type { ErrorCode } from '../../../errors/error-codes.ts';
import type { FieldDefinition, FieldDefinitionByType, FieldType } from '../../field-definition.ts';

/** Reports one problem. The caller knows the collection; the path is relative to it. */
export type Report = (path: string, code: ErrorCode, message: string) => void;

/** The fields of a collection that passed the shape check, by name. */
export type CheckedFields = ReadonlyMap<string, FieldDefinition>;

/** Where a field stands while its rules are checked. */
export interface FieldAt {
  /** `fields.<name>`, relative to the collection. */
  readonly path: string;
  /** The well-formed fields of the collection. */
  readonly fields: CheckedFields;
  /** The names of all its fields, well formed or not. */
  readonly fieldNames: readonly string[];
  readonly locales: readonly string[];
  readonly report: Report;
}

/**
 * What the config validator knows of one field type (plan repository,
 * ADR 0146). Each type has one, in a file of its own beside this one, and
 * `VALIDATION_PARTS` holds them all.
 */
export interface ValidationPart<Type extends FieldType> {
  /** The shape of a definition of this type, for the run-time check. */
  readonly schema: TSchema;
  /** The rules of the options of this type. The field has passed the shape check. */
  readonly check: (field: FieldDefinitionByType[Type], at: FieldAt) => void;
  /**
   * Whether a field written like this takes `unique`, on the field and as
   * one of the fields of a `unique` of the collection (ADR 0157): for one
   * type it depends on an option of the field (ADR 0181). The argument
   * has passed the shape check.
   */
  readonly takesUnique: (field: object) => boolean;
  /**
   * Whether a field written like this is one of the fields of an entry of
   * `indexes` of the collection: whether an order goes by it (ADR 0149,
   * 0182). The argument has passed the shape check.
   */
  readonly takesIndex: (field: object) => boolean;
  /** Whether full-text search can index a field of this type. */
  readonly isSearchable: boolean;
  /**
   * Whether a list may be sorted by a field written like this (ADR 0081).
   * The argument may not have passed the shape check, so nothing about it
   * is assumed.
   */
  readonly isSortableAsWritten: (field: Readonly<Record<string, unknown>>) => boolean;
  /**
   * Whether a field written like this can be the `titleField` of its
   * collection: whether its value is a line an editor reads a document by
   * (ADR 0151, 0181). The argument has passed the shape check.
   */
  readonly canBeTitle: (field: object) => boolean;
}
