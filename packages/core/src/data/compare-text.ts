/** Orders two texts by code unit, the same on every machine: never by a locale. */
export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
