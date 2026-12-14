import type { FieldType } from '@skelacms/core';

import { dateDescription } from './date.ts';
import type { DescriptionPart } from './description-part.ts';
import { enumDescription } from './enum.ts';
import { slugDescription } from './slug.ts';
import { textDescription } from './text.ts';

/**
 * What the SDK knows of every field type (plan repository, ADR 0146). A
 * type the core adds does not compile here until it has a part.
 */
export const DESCRIPTION_PARTS = {
  text: textDescription,
  slug: slugDescription,
  enum: enumDescription,
  date: dateDescription,
} satisfies Readonly<Record<FieldType, DescriptionPart>>;

/** Whether a value of a response names a field type this SDK knows. */
export function isFieldType(value: unknown): value is FieldType {
  return typeof value === 'string' && Object.hasOwn(DESCRIPTION_PARTS, value);
}
