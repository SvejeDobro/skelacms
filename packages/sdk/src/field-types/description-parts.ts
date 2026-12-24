import type { FieldType } from '@skelacms/core';

import { type Check, passes } from '../checks.ts';

import { booleanDescription } from './boolean.ts';
import { dateDescription } from './date.ts';
import { datetimeDescription } from './datetime.ts';
import { decimalDescription } from './decimal.ts';
import type { DescriptionPart } from './description-part.ts';
import { enumDescription } from './enum.ts';
import { integerDescription } from './integer.ts';
import { jsonDescription } from './json.ts';
import { moneyDescription } from './money.ts';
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
  datetime: datetimeDescription,
  integer: integerDescription,
  decimal: decimalDescription,
  boolean: booleanDescription,
  money: moneyDescription,
  json: jsonDescription,
} satisfies { readonly [Type in FieldType]: DescriptionPart<Type> };

/** Whether a value of a response names a field type this SDK knows. */
export function isFieldType(value: unknown): value is FieldType {
  return typeof value === 'string' && Object.hasOwn(DESCRIPTION_PARTS, value);
}

/** Every member the description of some type has. */
const MEMBERS_OF_A_DESCRIPTION: readonly string[] = [
  ...new Set(Object.values(DESCRIPTION_PARTS).flatMap((part) => Object.keys(part.checks))),
];

/**
 * Whether a value of a response is the description of a field: of a type
 * this SDK knows, with every member of that type as the type says, **and
 * with no member that belongs to another type**. So what the compiler
 * believes of a description (an enum has options, a text has none) is what
 * was read.
 */
export function isFieldDescription(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const described = value as Readonly<Record<string, unknown>>;
  const type = described['type'];
  if (!isFieldType(type)) return false;
  const checks: Readonly<Record<string, Check>> = DESCRIPTION_PARTS[type].checks;
  return (
    passes(checks, value) &&
    MEMBERS_OF_A_DESCRIPTION.every(
      (member) => Object.hasOwn(checks, member) || described[member] === undefined,
    )
  );
}
