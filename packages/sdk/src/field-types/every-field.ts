import type { EveryFieldDescription } from '@skelacms/core';

import { type Checks, isBoolean, isString, isText, optional } from '../checks.ts';

/** The checks of what every description of a field has. Each part adds those of its type. */
export const EVERY_FIELD_CHECKS = {
  name: isString,
  label: optional(isText),
  required: (value) => isBoolean(value) || value === 'always',
  localized: isBoolean,
  private: isBoolean,
  hasDefault: isBoolean,
  filterable: isBoolean,
  sortable: isBoolean,
} satisfies Checks<EveryFieldDescription>;
