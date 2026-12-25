import Type from 'typebox';

import { ERROR_CODES } from '../../../errors/error-codes.ts';
import type { SlugField } from '../../field-definition.ts';
import { MAX_SLUG_LENGTH } from '../../field-rules.ts';
import { baseFieldOptions, fieldId, number, strict } from '../field-schema-options.ts';
import { quoteList } from '../quote-list.ts';

import { isLength } from './lengths.ts';
import type { CheckedFields, Report, ValidationPart } from './validation-part.ts';

export const SlugFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('slug'),
    ...baseFieldOptions,
    from: Type.String({ description: 'the name of a text field' }),
    maxLength: Type.Optional(number),
  },
  strict,
);

function checkSlug(
  field: SlugField,
  path: string,
  fields: CheckedFields,
  fieldNames: readonly string[],
  report: Report,
): void {
  const textFields = fieldNames.filter((name) => fields.get(name)?.type === 'text');

  // Every slug has a limit; a definition may lower it and not raise it (ADR 0071).
  const { maxLength } = field;
  if (
    maxLength !== undefined &&
    (!isLength(maxLength) || maxLength < 1 || maxLength > MAX_SLUG_LENGTH)
  ) {
    report(
      `${path}.maxLength`,
      ERROR_CODES.CONFIG_INVALID_LIMIT,
      `The maxLength of a slug is a whole number from 1 to ${MAX_SLUG_LENGTH}; without one a slug has ${MAX_SLUG_LENGTH}. Got ${maxLength}.`,
    );
  }

  if (!fieldNames.includes(field.from)) {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_UNKNOWN_FIELD,
      `There is no field named "${field.from}". Text fields of this collection: ${quoteList(textFields)}.`,
    );
    return;
  }

  const source = fields.get(field.from);
  // The source exists but is malformed. That is reported where it is wrong.
  if (source === undefined) return;

  if (source.type !== 'text') {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_SLUG_SOURCE_NOT_TEXT,
      `"${field.from}" is a field of type "${source.type}". A slug is generated from a text field: ${quoteList(textFields)}.`,
    );
    return;
  }
  if (field.localized === true && source.localized !== true) {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_SLUG_SOURCE_NOT_LOCALIZED,
      `The slug is localized but "${field.from}" is not, so every locale would get the same slug. ` +
        `Set "localized: true" on "${field.from}", or remove it from the slug.`,
    );
  }
  // Nothing public is derived from a private field (ADR 0074).
  if (source.private === true && field.private !== true) {
    report(
      `${path}.from`,
      ERROR_CODES.CONFIG_PRIVATE_SLUG_SOURCE,
      `"${field.from}" is private, and a slug generated from it would publish what it holds. ` +
        `Generate the slug from a field that is not private, or set "private: true" on the slug.`,
    );
  }
}

export const slugValidation: ValidationPart<'slug'> = {
  schema: SlugFieldSchema,
  check: (field, { path, fields, fieldNames, report }) => {
    checkSlug(field, path, fields, fieldNames, report);
  },
  takesUnique: () => true,
  takesIndex: () => true,
  isSearchable: true,
  // Every slug has a limit, and none is above the longest sortable text (ADR 0071).
  isSortableAsWritten: () => true,
  canBeTitle: () => true,
};
