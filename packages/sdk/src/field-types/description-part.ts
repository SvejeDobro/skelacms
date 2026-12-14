import type { FieldDescriptionByType, FieldType } from '@skelacms/core';

import type { Checks } from '../checks.ts';

/**
 * What the SDK knows of one field type (plan repository, ADR 0146): how it
 * reads the description of a field of that type. Each type has one, in a
 * file of its own beside this one, and `DESCRIPTION_PARTS` holds them all.
 */
export interface DescriptionPart<Type extends FieldType> {
  /**
   * One check for every member of the description of this type, and for no
   * other: a member the core adds to it does not compile until it has a
   * check here. A member that is required in the type has a check that
   * refuses its absence.
   */
  readonly checks: Checks<FieldDescriptionByType[Type]>;
}
