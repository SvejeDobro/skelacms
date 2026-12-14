// The search parameters of the list (plan repository, ADR 0133). A URL is
// input: each value is held to a pattern or dropped, before anything uses
// it. The cursor is passed on as text and judged by the server (ADR 0078).

export interface ListSearch {
  /** The locale of the content. Whether the project has it is checked where the project is known. */
  readonly locale?: string;
  /** Part of a title to filter by. */
  readonly title?: string;
  /** The cursor of a page. */
  readonly after?: string;
}

const LOCALE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
/** The longest text a filter value may be (ADR 0075). */
export const MAX_TITLE = 200;
/** A cursor of the server is at most this long (ADR 0112); a longer one is not one. */
export const MAX_CURSOR = 5000;
const CURSOR = /^[A-Za-z0-9_-]+$/;

/**
 * What the list may read from a URL. A value that fails its check is
 * dropped, never repaired: the router then writes the corrected URL in
 * place of the one that was asked for.
 */
export function checkListSearch(search: Readonly<Record<string, unknown>>): ListSearch {
  const { locale, title, after } = search;
  return {
    ...(typeof locale === 'string' && LOCALE.test(locale) ? { locale } : {}),
    ...(typeof title === 'string' && title.length > 0 && title.length <= MAX_TITLE
      ? { title }
      : {}),
    ...(typeof after === 'string' && after.length <= MAX_CURSOR && CURSOR.test(after)
      ? { after }
      : {}),
  };
}

/** Whether the search as it was written is the search that passed the check: nothing dropped, nothing changed. */
export function isChecked(
  written: Readonly<Record<string, unknown>>,
  checked: ListSearch,
): boolean {
  const kept: Readonly<Record<string, unknown>> = { ...checked };
  const names = Object.keys(written);
  return (
    names.length === Object.keys(kept).length && names.every((name) => written[name] === kept[name])
  );
}
