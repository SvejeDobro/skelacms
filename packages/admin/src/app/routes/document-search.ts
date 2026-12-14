// The search parameters of a document (plan repository, ADR 0133, 0143):
// the locale of the content, and nothing else.

export interface DocumentSearch {
  /** The locale of the content. Whether the project has it is checked where the project is known. */
  readonly locale?: string;
}

const LOCALE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/** What a form may read from a URL. A value that fails its check is dropped, never repaired. */
export function checkDocumentSearch(search: Readonly<Record<string, unknown>>): DocumentSearch {
  const { locale } = search;
  return typeof locale === 'string' && LOCALE.test(locale) ? { locale } : {};
}

/** The id of a document as the API writes one: a UUID. Anything else is no document, and is not asked for. */
export const DOCUMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
