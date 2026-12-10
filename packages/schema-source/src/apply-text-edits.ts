/**
 * One change to a text: the characters from `start` up to `end` are
 * replaced by `newText`. Offsets count UTF-16 code units, as JavaScript
 * strings and the positions of the TypeScript compiler do. An edit with
 * `start` equal to `end` inserts.
 */
export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly newText: string;
}

/**
 * Applies edits to a text and returns the new text. Everything outside the
 * edited ranges is kept exactly, which is how tooling changes a definition
 * file without touching its formatting and comments (plan repository,
 * ADR 0043).
 *
 * All offsets refer to the original text. The edits may come in any order.
 * Insertions at the same offset are applied in the order given.
 *
 * Two edits that overlap, or an edit outside the text, are a bug in the
 * caller and throw a `RangeError`: applying them would produce a text
 * nobody asked for.
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
  // Array.prototype.sort is stable, so equal offsets keep the given order.
  const ordered = [...edits].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );

  let result = '';
  let position = 0;
  for (const edit of ordered) {
    if (
      !Number.isInteger(edit.start) ||
      !Number.isInteger(edit.end) ||
      edit.start < 0 ||
      edit.end < edit.start ||
      edit.end > text.length
    ) {
      throw new RangeError(
        `A text edit from ${edit.start} to ${edit.end} does not fit a text of length ${text.length}.`,
      );
    }
    if (edit.start < position) {
      throw new RangeError(`Two text edits overlap at offset ${edit.start}.`);
    }
    result += text.slice(position, edit.start) + edit.newText;
    position = edit.end;
  }
  return result + text.slice(position);
}
