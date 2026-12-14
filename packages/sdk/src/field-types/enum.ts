import type { DescriptionPart } from './description-part.ts';

// An enum without options is no field a form can show.
export const enumDescription: DescriptionPart = {
  isComplete: (description) => description['options'] !== undefined,
};
