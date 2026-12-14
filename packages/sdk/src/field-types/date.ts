import type { DescriptionPart } from './description-part.ts';

// The golden example of a field type in the SDK (plan repository,
// ADR 0146): everything the SDK knows of a date is in this object.
//
// A date needs nothing more than every field has.
export const dateDescription: DescriptionPart = { isComplete: () => true };
