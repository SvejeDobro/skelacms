import type { DescriptionPart } from './description-part.ts';

// A text needs nothing more than every field has.
export const textDescription: DescriptionPart = { isComplete: () => true };
