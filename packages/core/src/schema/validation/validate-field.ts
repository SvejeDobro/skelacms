import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { FieldDefinition } from '../field-definition.ts';

import { checkLocalizedText } from './check-localized-text.ts';
import { checkByType } from './field-types/validation-parts.ts';
import type { CheckedFields, Report } from './field-types/validation-part.ts';

/**
 * Checks the rules of one field: the options every type shares, then those
 * of its type. The field has passed the shape check. Its `id` and its name
 * are checked by the caller, which sees all collections.
 *
 * @param fields     the well-formed fields of the collection
 * @param fieldNames the names of all its fields, well formed or not
 */
export function validateField(
  name: string,
  field: FieldDefinition,
  fields: CheckedFields,
  fieldNames: readonly string[],
  locales: readonly string[],
  report: Report,
): void {
  const path = `fields.${name}`;

  checkLocalizedText(field.label, `${path}.label`, locales, report);
  checkLocalizedText(field.description, `${path}.description`, locales, report);
  checkUnique(field, path, report);
  checkLive(field, path, report);
  checkDefaults(field, path, report);

  checkByType(field, { path, fields, fieldNames, locales, report });
}

function checkUnique(field: FieldDefinition, path: string, report: Report): void {
  if (field.unique === undefined || field.unique === true) return;

  const scope = field.unique.scope;
  scope.forEach((entry, index) => {
    if (scope.indexOf(entry) !== index) {
      report(
        `${path}.unique.scope[${index}]`,
        ERROR_CODES.CONFIG_DUPLICATE_UNIQUE_SCOPE,
        `"${entry}" is listed twice.`,
      );
    }
  });

  if (scope.includes('locale') && field.localized !== true) {
    report(
      `${path}.unique.scope`,
      ERROR_CODES.CONFIG_UNIQUE_SCOPE_NOT_LOCALIZED,
      'The field is not localized, so it has one value and cannot be unique per locale. ' +
        'Use "unique: true", or set "localized: true".',
    );
  }
}

function checkLive(field: FieldDefinition, path: string, report: Report): void {
  // Every field type that exists so far is a scalar. When arrays, groups,
  // blocks and relations arrive, they are refused here as well.
  if (field.live === true && field.localized === true) {
    report(
      `${path}.live`,
      ERROR_CODES.CONFIG_LIVE_FIELD_NOT_ALLOWED,
      'A live field cannot be localized. Only top-level scalar fields with one value can be live.',
    );
  }
}

function checkDefaults(field: FieldDefinition, path: string, report: Report): void {
  // Which field types have which of the two options is a matter of shape.
  // That they exclude each other is a rule.
  if ('default' in field && 'defaultFrom' in field) {
    report(
      `${path}.defaultFrom`,
      ERROR_CODES.CONFIG_DEFAULT_CONFLICT,
      'A field has either "default", a literal, or "defaultFrom", a generator. Remove one of them.',
    );
  }
}
