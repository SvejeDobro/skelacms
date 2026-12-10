/** Formats values for a message: `"a", "b", "c"`. */
export function quoteList(values: readonly string[]): string {
  return values.map((value) => `"${value}"`).join(', ');
}
