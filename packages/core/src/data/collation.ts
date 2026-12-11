/**
 * The name of the ICU collation that the text of a locale is matched and
 * sorted under (plan repository, ADR 0077).
 *
 * **The list of the project's locales is the only source of this name.**
 * The caller passes an entry of that list, never what a request sent, and
 * writes the name into a statement as an identifier or passes it as a value.
 */
export function icuCollationOf(locale: string): string {
  return `${locale}-x-icu`;
}
