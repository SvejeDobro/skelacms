/** The number of single-character edits that turn one string into another. */
function editDistance(from: string, to: string): number {
  let previous = Array.from({ length: to.length + 1 }, (_, index) => index);

  for (let row = 1; row <= from.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= to.length; column += 1) {
      const substitution = (previous[column - 1] ?? 0) + (from[row - 1] === to[column - 1] ? 0 : 1);
      const deletion = (previous[column] ?? 0) + 1;
      const insertion = (current[column - 1] ?? 0) + 1;
      current.push(Math.min(substitution, deletion, insertion));
    }
    previous = current;
  }

  return previous[to.length] ?? 0;
}

/**
 * The candidate that a misspelled word most likely stands for, or undefined
 * when none is near. How near depends on the length of the longer word: up
 * to three characters only a difference in case counts, four characters allow
 * one edit, and longer words two. So "requried" finds "required" and "typ"
 * finds "type", but "in" does not find "id".
 */
export function closestMatch(word: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const length = Math.max(word.length, candidate.length);
    const limit = length <= 3 ? 0 : length === 4 ? 1 : 2;
    const distance = editDistance(word.toLowerCase(), candidate.toLowerCase());
    if (distance <= limit && distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return best;
}
