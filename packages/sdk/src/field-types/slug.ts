import type { DescriptionPart } from './description-part.ts';

// A slug without the field it is generated from is no field a form can show.
export const slugDescription: DescriptionPart = {
  isComplete: (description) => description['from'] !== undefined,
};
