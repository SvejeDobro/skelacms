import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { LocalizedText } from '../field-definition.ts';

import { quoteList } from './quote-list.ts';
import type { Report } from './field-types/validation-part.ts';

/** Checks that every locale in a label or description is a configured one. */
export function checkLocalizedText(
  text: LocalizedText | undefined,
  path: string,
  locales: readonly string[],
  report: Report,
): void {
  for (const locale of Object.keys(text ?? {})) {
    if (!locales.includes(locale)) {
      report(
        `${path}.${locale}`,
        ERROR_CODES.CONFIG_UNKNOWN_LOCALE,
        `"${locale}" is not a configured locale. Configured locales: ${quoteList(locales)}.`,
      );
    }
  }
}
