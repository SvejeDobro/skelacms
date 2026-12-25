// The text a form keeps for a list of options (plan repository, ADR 0184).
// A form holds every value as text (ADR 0154), and says that a field was
// changed by comparing two texts. So the text of a list is written one
// way only: its elements as JSON, in an order that does not depend on the
// order they were checked in, or on the order the server holds them in.
// Two lists of the same elements are then the same text, and a value that
// was not touched is not sent.

/** The elements of the text of a list. The empty text, and a text that is no list, has none. */
export function elementsOf(typed: string): string[] {
  if (typed === '') return [];
  let value: unknown;
  try {
    value = JSON.parse(typed);
  } catch {
    return [];
  }
  return Array.isArray(value)
    ? value.filter((element): element is string => typeof element === 'string')
    : [];
}

/**
 * Elements the description of the field does not have as options, each
 * once, in the order given. There is one when the description is out of
 * date in an admin left open: the server knows an option the page does
 * not yet.
 */
export function unknownOf(elements: readonly string[], options: readonly string[]): string[] {
  return [...new Set(elements)].filter((element) => !options.includes(element));
}

/**
 * The text of a list: the elements that are options in the order of the
 * definition, and after them those that are not, in the order of
 * `unknown`. The empty text for no element: nothing checked is no value.
 */
export function listAsText(
  elements: readonly string[],
  options: readonly string[],
  unknown: readonly string[] = unknownOf(elements, options),
): string {
  const ordered = [...options, ...unknown].filter((one) => elements.includes(one));
  return ordered.length === 0 ? '' : JSON.stringify(ordered);
}
